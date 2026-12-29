import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import {
  commitManagedSkillVersion,
  getActiveManagedSkill,
  getAgentConfig,
  getCloudSkill,
  getUninstalledCloudSkillType,
  isManagedCloudSkill,
  ManagedSkillConflictError,
  ManagedSkillInvalidRestoreError,
  setManagedVersionChoice,
  wasCloudSkillUninstalled,
} from '@/lib/db';
import {
  extractSkillArchive,
  getManagedSkillPackagesDir,
  hashSkillTree,
  isManagedRootUsable,
  isValidSkillName,
  managedStagingDir,
  managedVersionRootPath,
  portableSkillLinks,
  validateManagedSkillRoot,
} from './managed-skill-storage';

export interface InstallCloudBody {
  name: string;
  url: string;
  fileHash?: string;
  type?: string;
  automatic?: boolean;
  restoreAgentId?: string;
  legacyTargetId?: string;
  updateOnly?: boolean;
  expectedRevision?: number;
  repair?: boolean;
  pinVersion?: boolean;
}

function conflict() {
  return NextResponse.json({ error: 'Skill publication conflict' }, { status: 409 });
}

function cleanupEmptyPackageDir(packageDir: string) {
  try {
    if (fs.existsSync(packageDir) && !fs.readdirSync(packageDir).length) {
      fs.rmdirSync(packageDir);
    }
  } catch {
    // Non-fatal cleanup helper.
  }
}

export async function publishManagedCloudPackage(body: InstallCloudBody, version?: string) {
  const { name, url, fileHash, type, restoreAgentId } = body;
  if (!isValidSkillName(name) || !url) {
    return NextResponse.json({ error: 'Invalid skill name or URL' }, { status: 400 });
  }
  try {
    const isAutomatic = !!(body.automatic || body.updateOnly);
    const skipAutomatic = () => isAutomatic && wasCloudSkillUninstalled(name);
    const skipped = () => NextResponse.json({ success: true, skillName: name, skipped: true });
    if (skipAutomatic()) return skipped();

    const existing = getCloudSkill(name);
    const restoring = wasCloudSkillUninstalled(name);
    const validRestore = () => {
      if (restoreAgentId === undefined) return true;
      if (!restoring || body.automatic || typeof restoreAgentId !== 'string' || !restoreAgentId) {
        return false;
      }
      const storedType = existing?.type ?? getUninstalledCloudSkillType(name) ?? null;
      if (storedType !== 'expert') return false;
      if (type && type !== storedType) return false;
      const defaults = getAgentConfig(restoreAgentId)?.config.defaultSkills;
      return Array.isArray(defaults) && defaults.includes(name);
    };
    const invalidAgent = () => NextResponse.json({ error: 'Invalid restore agent' }, { status: 400 });
    if (!validRestore()) return invalidAgent();

    const startRevision = existing?.revision ?? 0;
    if (body.expectedRevision !== undefined && body.expectedRevision !== startRevision) return conflict();
    // Scheduled/automatic updates respect an explicit version pin.
    if (isAutomatic && existing?.versionChoice && version !== existing.versionChoice) {
      return skipped();
    }

    const active = isManagedCloudSkill(existing) && existing.activeVersionId
      ? getActiveManagedSkill(name)
      : null;
    const activeUsable = !!active && isManagedRootUsable(active.version.rootPath).usable;
    const shouldPin = body.pinVersion ?? (!isAutomatic && version !== undefined);
    const nextVersionChoice = isAutomatic
      ? (existing?.versionChoice ?? null)
      : (shouldPin && version !== undefined ? version : null);
    const pinChanged = !!existing && existing.versionChoice !== nextVersionChoice;

    // Idempotent no-op when the requested version/hash is already active and usable.
    if (activeUsable && !body.repair) {
      const sameVersion = !!version && active!.version.version === version;
      const sameHash = !version && !!fileHash && existing?.fileHash === fileHash;
      if (sameVersion || sameHash) {
        if (pinChanged) {
          const updatedRevision = setManagedVersionChoice(name, nextVersionChoice, body.expectedRevision ?? startRevision);
          if (updatedRevision === null) return conflict();
          return NextResponse.json({
            success: true, skillName: name, version, skipped: false,
            packageId: existing!.packageId, versionId: existing!.activeVersionId, revision: updatedRevision,
          });
        }
        return skipped();
      }
    }

    const zipRes = await fetch(url);
    if (!zipRes.ok) {
      return NextResponse.json({ error: `Failed to download skill from ${url}` }, { status: 502 });
    }
    const zipBuffer = Buffer.from(await zipRes.arrayBuffer());

    const packageId = existing?.packageId ?? `pkg-${randomUUID()}`;
    const versionId = randomUUID();
    const versionDir = path.join(getManagedSkillPackagesDir(), packageId, versionId);
    const packageDir = path.dirname(versionDir);
    const finalRoot = managedVersionRootPath(packageId, versionId);
    const staging = managedStagingDir();
    let publishedRoot = false;
    let committed = false;
    try {
      fs.mkdirSync(staging, { recursive: true });
      const stagedPackageDir = path.join(staging, 'version', 'root', name);
      if (!(await extractSkillArchive(zipBuffer, staging, stagedPackageDir))) {
        return NextResponse.json({ error: 'Failed to extract skill package' }, { status: 422 });
      }
      if (!portableSkillLinks(stagedPackageDir)) {
        return NextResponse.json({ error: 'Skill package links must stay inside the package' }, { status: 422 });
      }
      fs.mkdirSync(packageDir, { recursive: true });
      fs.renameSync(path.join(staging, 'version'), versionDir);
      publishedRoot = true;
      // Remove staging before validating from the final published location so
      // links that depended on temporary extraction paths cannot pass.
      fs.rmSync(staging, { recursive: true, force: true });

      const finalPackageDir = path.join(finalRoot, name);
      if (!fs.lstatSync(finalPackageDir, { throwIfNoEntry: false })?.isDirectory()
        || !portableSkillLinks(finalPackageDir)) {
        return NextResponse.json({ error: 'Skill package links must stay inside the package' }, { status: 422 });
      }
      const manifest = await validateManagedSkillRoot(finalRoot);
      if (!manifest) {
        return NextResponse.json({ error: 'No valid skill declaration' }, { status: 422 });
      }

      const declarations = [...new Set(manifest.declarations)].sort();
      const commands = [...new Set(manifest.commands)].sort();
      const rootPath = path.relative(getManagedSkillPackagesDir(), finalRoot);
      const treeHash = hashSkillTree(finalRoot);

      const outcome = commitManagedSkillVersion({
        name,
        packageId,
        versionId,
        existing,
        restoring,
        startRevision,
        expectedRevision: body.expectedRevision,
        automatic: body.automatic,
        updateOnly: body.updateOnly,
        restoreAgentId,
        validateRestore: validRestore,
        fileHash,
        type,
        version,
        nextVersionChoice,
        rootPath,
        declarations,
        commands,
        treeHash,
      });
      if (outcome.skipped) return skipped();
      committed = true;
      return NextResponse.json({
        success: true, skillName: name, version, skipped: false,
        packageId, versionId, revision: outcome.revision,
      });
    } catch (error) {
      if (error instanceof ManagedSkillInvalidRestoreError) return invalidAgent();
      if (error instanceof ManagedSkillConflictError) return conflict();
      throw error;
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
      if (publishedRoot && !committed) {
        fs.rmSync(versionDir, { recursive: true, force: true });
        cleanupEmptyPackageDir(packageDir);
      }
    }
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to install cloud skill' },
      { status: 500 },
    );
  }
}
