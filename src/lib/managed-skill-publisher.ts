import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NextResponse } from 'next/server';
import {
  flushObservedLegacyDeclarations, getActiveManagedSkill, getAgentConfig, getDb, getCloudSkill,
  restoreCloudSkillPreferences, wasCloudSkillUninstalled,
} from '@/lib/db';
import {
  getManagedSkillPackagesDir, managedStagingDir, managedVersionRootPath, portableSkillLinks,
  resolveManagedRootPath, validateManagedSkillRoot,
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
}

class PublishConflict extends Error {}

function conflict() {
  return NextResponse.json({ error: 'Skill publication conflict' }, { status: 409 });
}

function validName(name: unknown): name is string {
  return typeof name === 'string' && !!name && name !== '.' && name !== '..' && !/[/\\]/.test(name);
}

async function extractArchive(zipBuffer: Buffer, target: string, name: string): Promise<boolean> {
  const extracted = path.join(target, 'extracted');
  fs.mkdirSync(extracted, { recursive: true });
  const archive = path.join(target, 'package.zip');
  fs.writeFileSync(archive, zipBuffer);
  try {
    const extractZip = (await import('extract-zip')).default;
    await extractZip(archive, { dir: extracted });
  } catch {
    return false;
  }
  const entries = fs.readdirSync(extracted, { withFileTypes: true }).filter(entry => !entry.name.startsWith('.'));
  const wrapper = entries.length === 1 && entries[0].isDirectory() ? path.join(extracted, entries[0].name) : undefined;
  const source = wrapper && fs.existsSync(path.join(wrapper, 'SKILL.md')) ? wrapper : extracted;
  const stagedRoot = path.join(target, 'version', 'root');
  fs.mkdirSync(stagedRoot, { recursive: true });
  fs.cpSync(source, path.join(stagedRoot, name), { recursive: true, errorOnExist: true, verbatimSymlinks: true });
  return true;
}

export async function publishManagedCloudPackage(body: InstallCloudBody, version?: string) {
  const { name, url, fileHash, type, restoreAgentId } = body;
  if (!validName(name) || !url) {
    return NextResponse.json({ error: 'Invalid skill name or URL' }, { status: 400 });
  }
  try {
    const skipAutomatic = () => (body.automatic || body.updateOnly) && wasCloudSkillUninstalled(name);
    const skipped = () => NextResponse.json({ success: true, skillName: name, skipped: true });
    if (skipAutomatic()) return skipped();

    const existing = getCloudSkill(name);
    const restoring = wasCloudSkillUninstalled(name);
    if (restoreAgentId !== undefined) {
      if (!restoring || body.automatic || typeof restoreAgentId !== 'string' || !restoreAgentId) {
        return NextResponse.json({ error: 'Invalid restore agent' }, { status: 400 });
      }
      const defaults = getAgentDefaults(restoreAgentId);
      if (!Array.isArray(defaults) || !defaults.includes(name)) {
        return NextResponse.json({ error: 'Invalid restore agent' }, { status: 400 });
      }
    }

    const startRevision = existing?.revision ?? 0;
    if (body.expectedRevision !== undefined && body.expectedRevision !== startRevision) return conflict();
    // Scheduled/automatic updates respect an explicit version pin.
    if ((body.automatic || body.updateOnly) && existing?.versionChoice && version !== existing.versionChoice) {
      return skipped();
    }
    // Re-publishing the exact same hash is a no-op while a usable active version
    // exists. A missing active root is repairable through the same publish flow.
    const activeRoot = existing?.packageId && existing.activeVersionId
      ? resolveManagedRootPath(getActiveManagedSkill(name)?.version.rootPath ?? '')
      : undefined;
    const activeUsable = !!activeRoot && !!fs.lstatSync(activeRoot, { throwIfNoEntry: false })?.isDirectory();
    if (!version && fileHash && existing?.fileHash === fileHash && activeUsable) return skipped();

    const zipRes = await fetch(url);
    if (!zipRes.ok) {
      return NextResponse.json({ error: `Failed to download skill from ${url}` }, { status: 502 });
    }
    const zipBuffer = Buffer.from(await zipRes.arrayBuffer());

    const packageId = existing?.packageId ?? `pkg-${randomUUID()}`;
    const versionId = randomUUID();
    const versionDir = path.join(getManagedSkillPackagesDir(), packageId, versionId);
    const finalRoot = managedVersionRootPath(packageId, versionId);
    const staging = managedStagingDir();
    let publishedRoot = false;
    try {
      fs.mkdirSync(staging, { recursive: true });
      if (!(await extractArchive(zipBuffer, staging, name))) {
        return NextResponse.json({ error: 'Failed to extract skill package' }, { status: 422 });
      }
      if (!portableSkillLinks(path.join(staging, 'version', 'root'))) {
        return NextResponse.json({ error: 'Skill package links must stay inside the package' }, { status: 422 });
      }
      fs.mkdirSync(path.dirname(versionDir), { recursive: true });
      fs.renameSync(path.join(staging, 'version'), versionDir);
      publishedRoot = true;
      const manifest = await validateManagedSkillRoot(finalRoot);
      if (!manifest) {
        fs.rmSync(versionDir, { recursive: true, force: true });
        publishedRoot = false;
        return NextResponse.json({ error: 'No valid skill declaration' }, { status: 422 });
      }

      const declarations = [...new Set(manifest.declarations)].sort();
      const commands = [...new Set(manifest.commands)].sort();
      const declarationsJson = JSON.stringify(declarations);
      const commandsJson = JSON.stringify(commands);
      const nextVersionChoice = version !== undefined
        ? version
        : (restoring && existing?.versionChoice ? existing.versionChoice : null);
      const rootPath = path.relative(getManagedSkillPackagesDir(), finalRoot);
      let committed = false;
      try {
        const commit = getDb().transaction(() => {
          const current = getCloudSkill(name);
          if (wasCloudSkillUninstalled(name) !== restoring) throw new PublishConflict();
          if (existing) {
            if (!current || !current.packageId || current.packageId !== packageId
              || current.revision !== startRevision) throw new PublishConflict();
          } else if (current) {
            throw new PublishConflict();
          }
          if (body.expectedRevision !== undefined && (current?.revision ?? 0) !== body.expectedRevision) {
            throw new PublishConflict();
          }
          // Every committed skill write transaction persists all read-only
          // legacy observations before mutating skill rows.
          flushObservedLegacyDeclarations();
          let revision: number;
          if (current) {
            const updated = getDb().prepare(`
              UPDATE cloud_skills
              SET file_hash = ?, type = COALESCE(?, type), command_names = ?,
                  installation_id = ?, active_version_id = ?, version_choice = ?, revision = revision + 1,
                  updated_at = datetime('now')
              WHERE skill_name = ? AND package_id = ? AND revision = ?
            `).run(fileHash ?? null, type ?? null, commandsJson, `managed:${versionId}`, versionId,
              nextVersionChoice, name, packageId, startRevision);
            if (updated.changes !== 1) throw new PublishConflict();
            revision = startRevision + 1;
          } else {
            getDb().prepare(`
              INSERT INTO cloud_skills (
                skill_name, file_hash, type, setting_key, installation_id, command_names,
                installed_at, updated_at, package_id, active_version_id, version_choice, revision
              ) VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'), ?, ?, ?, 1)
            `).run(name, fileHash ?? null, type ?? null, `cloud:${randomUUID()}`, `managed:${versionId}`,
              commandsJson, packageId, versionId, nextVersionChoice);
            revision = 1;
          }
          getDb().prepare(`
            INSERT INTO cloud_skill_versions (
              version_id, skill_name, package_id, version, file_hash, root_path, declarations, commands
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(versionId, name, packageId, version ?? null, fileHash ?? null, rootPath,
            declarationsJson, commandsJson);
          if (restoring) restoreCloudSkillPreferences(name, restoreAgentId, declarations);
          committed = true;
          return revision;
        });
        const revision = commit.immediate();
        return NextResponse.json({
          success: true, skillName: name, version, skipped: false,
          packageId, versionId, revision,
        });
      } catch (error) {
        if (!committed) fs.rmSync(versionDir, { recursive: true, force: true });
        if (error instanceof PublishConflict) return conflict();
        throw error;
      }
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
      if (!publishedRoot) fs.rmSync(versionDir, { recursive: true, force: true });
    }
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to install cloud skill' },
      { status: 500 },
    );
  }
}

function getAgentDefaults(agentId: string): unknown {
  return getAgentConfig(agentId)?.config.defaultSkills;
}
