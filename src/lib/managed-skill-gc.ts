import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  getAllManagedSkillVersions,
  getCloudSkill,
  getDb,
  getManagedSkillVersions,
  isManagedCloudSkill,
  type ManagedSkillVersionRecord,
} from '@/lib/db';
import {
  getManagedSkillPackagesDir,
  hashSkillTree,
  isManagedRootUsable,
  validateManagedSkillRoot,
} from './managed-skill-storage';

export interface ManagedSkillGcOptions {
  dryRun?: boolean;
  stagingMaxAgeMs?: number;
}

export interface ManagedSkillGcVersionEntry {
  skillName: string;
  packageId: string;
  versionId: string;
  version: string | null;
  rootPath: string;
  reasons?: string[];
  reason?: string;
}

export interface ManagedSkillGcResult {
  dryRun: boolean;
  removedVersions: ManagedSkillGcVersionEntry[];
  retainedVersions: ManagedSkillGcVersionEntry[];
  removedStagingDirs: string[];
  skipped: Array<{ path: string; reason: string }>;
}

async function versionIntegrity(
  version: ManagedSkillVersionRecord,
): Promise<'ok' | 'unverified' | 'missing' | 'modified' | 'invalid'> {
  if (!version.treeHash) return 'unverified';
  const rootInfo = isManagedRootUsable(version.rootPath);
  if (!rootInfo.usable || !rootInfo.root) return 'missing';
  try {
    if (hashSkillTree(rootInfo.root) !== version.treeHash) return 'modified';
  } catch {
    return 'modified';
  }
  const manifest = await validateManagedSkillRoot(rootInfo.root);
  if (!manifest) return 'invalid';
  return 'ok';
}

function versionEntry(version: ManagedSkillVersionRecord, extra: Partial<ManagedSkillGcVersionEntry>) {
  return {
    skillName: version.skillName,
    packageId: version.packageId,
    versionId: version.versionId,
    version: version.version,
    rootPath: version.rootPath,
    ...extra,
  };
}

/**
 * Garbage collect managed versions only after retention analysis:
 * - active version is never deleted;
 * - explicitly pinned version(s) are never deleted;
 * - one newest verified rollback/restore candidate is retained;
 * - modified/unverified versions are retained rather than guessed away.
 */
export async function collectManagedSkillGc(options: ManagedSkillGcOptions = {}): Promise<ManagedSkillGcResult> {
  const dryRun = !!options.dryRun;
  const stagingMaxAgeMs = options.stagingMaxAgeMs ?? 60 * 60 * 1000;
  const db = getDb();
  const packagesDir = getManagedSkillPackagesDir();
  const allVersions = getAllManagedSkillVersions();
  const skillNames = new Set(allVersions.map(version => version.skillName));
  const result: ManagedSkillGcResult = {
    dryRun,
    removedVersions: [],
    retainedVersions: [],
    removedStagingDirs: [],
    skipped: [],
  };

  for (const skillName of [...skillNames].sort()) {
    const record = getCloudSkill(skillName);
    const managed = isManagedCloudSkill(record) ? record : null;
    const versions = getManagedSkillVersions(skillName);
    const keep = new Map<string, string[]>();
    const addKeep = (versionId: string, reason: string) => {
      const reasons = keep.get(versionId) ?? [];
      if (!reasons.includes(reason)) reasons.push(reason);
      keep.set(versionId, reasons);
    };

    if (managed?.activeVersionId) addKeep(managed.activeVersionId, 'active');
    const pinnedVersion = managed?.versionChoice ?? null;
    if (pinnedVersion) {
      for (const version of versions) {
        if (version.version === pinnedVersion) addKeep(version.versionId, 'pinned');
      }
    }

    let rollbackChosen = false;
    if (!managed?.activeVersionId) {
      // An uninstalled package may already retain a usable pinned version;
      // that version also serves as the restore candidate.
      for (const version of versions) {
        if (keep.has(version.versionId) && await versionIntegrity(version) === 'ok') {
          addKeep(version.versionId, 'uninstalled-restore');
          rollbackChosen = true;
          break;
        }
      }
    }
    for (const version of versions) {
      if (keep.has(version.versionId)) continue;
      if (managed && version.packageId !== managed.packageId) {
        addKeep(version.versionId, 'other-package');
        continue;
      }
      if (!managed?.activeVersionId) {
        // Uninstalled package: retain the newest usable version for restore.
        if (!rollbackChosen && await versionIntegrity(version) === 'ok') {
          addKeep(version.versionId, 'uninstalled-restore');
          rollbackChosen = true;
        }
        continue;
      }
      if (!rollbackChosen && await versionIntegrity(version) === 'ok') {
        addKeep(version.versionId, 'rollback');
        rollbackChosen = true;
      }
    }
    // Keep the newest row for an uninstalled package even if no version is
    // fully verified, unless another version is already retained.
    if (!managed && versions.length && ![...keep.keys()].some(id => versions.some(v => v.versionId === id))) {
      addKeep(versions[0].versionId, 'unowned-package');
    }
    if (managed && !managed.activeVersionId && versions.length
      && ![...keep.keys()].some(id => versions.some(v => v.versionId === id))) {
      addKeep(versions[0].versionId, 'uninstalled-restore');
    }

    for (const version of versions) {
      const retainedReasons = keep.get(version.versionId);
      if (retainedReasons?.length) {
        result.retainedVersions.push(versionEntry(version, { reasons: retainedReasons }));
        continue;
      }
      const integrity = await versionIntegrity(version);
      if (integrity === 'unverified' || integrity === 'modified' || integrity === 'invalid') {
        result.retainedVersions.push(versionEntry(version, { reasons: [integrity] }));
        result.skipped.push({ path: version.rootPath, reason: integrity });
        continue;
      }
      if (integrity === 'missing') {
        // Stale record whose files are already gone: remove only the DB row.
        result.removedVersions.push(versionEntry(version, { reason: 'missing-directory' }));
        if (!dryRun) {
          db.prepare('DELETE FROM cloud_skill_versions WHERE version_id = ? AND package_id = ? AND skill_name = ?')
            .run(version.versionId, version.packageId, version.skillName);
        }
        continue;
      }
      // integrity === ok, verified unmodified managed version eligible for GC.
      result.removedVersions.push(versionEntry(version, { reason: 'old-version' }));
      if (dryRun) continue;
      const rootInfo = isManagedRootUsable(version.rootPath);
      const versionDir = rootInfo.root ? path.dirname(rootInfo.root) : null;
      let tempDir: string | null = null;
      if (versionDir && versionDir.startsWith(packagesDir + path.sep)) {
        tempDir = path.join(packagesDir, `.gc-${randomUUID()}`);
        try {
          fs.renameSync(versionDir, tempDir);
        } catch {
          result.removedVersions.pop();
          result.retainedVersions.push(versionEntry(version, { reasons: ['delete-failed'] }));
          result.skipped.push({ path: version.rootPath, reason: 'delete-failed' });
          continue;
        }
      }
      let deleted = false;
      try {
        deleted = db.transaction(() => {
          const active = getCloudSkill(version.skillName);
          if (isManagedCloudSkill(active) && active.activeVersionId === version.versionId) {
            throw new Error('Refusing to delete active managed version');
          }
          const outcome = db.prepare(`
            DELETE FROM cloud_skill_versions
            WHERE version_id = ? AND package_id = ? AND skill_name = ?
          `).run(version.versionId, version.packageId, version.skillName);
          return outcome.changes === 1;
        }).immediate();
      } catch {
        deleted = false;
      }
      if (!deleted) {
        if (tempDir && versionDir) {
          try { fs.renameSync(tempDir, versionDir); } catch { /* best effort restore */ }
        }
        result.removedVersions.pop();
        result.retainedVersions.push(versionEntry(version, { reasons: ['delete-failed'] }));
        result.skipped.push({ path: version.rootPath, reason: 'delete-failed' });
        continue;
      }
      if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
      const packageDir = versionDir ? path.dirname(versionDir) : null;
      if (packageDir) {
        try {
          const remaining = fs.existsSync(packageDir) ? fs.readdirSync(packageDir) : [];
          const referenced = db.prepare('SELECT 1 FROM cloud_skills WHERE package_id = ?').get(version.packageId);
          if (!remaining.length && !referenced) fs.rmdirSync(packageDir);
        } catch {
          // Non-fatal package directory cleanup.
        }
      }
    }
  }

  // Never delete unrecorded package/version directories; only clean stale
  // application-created staging/gc temp directories.
  try {
    if (fs.existsSync(packagesDir)) {
      const recordedRoots = new Set(allVersions.map(version => {
        const info = isManagedRootUsable(version.rootPath);
        return info.root ? path.dirname(info.root) : '';
      }).filter(Boolean));
      for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const full = path.join(packagesDir, entry.name);
        if (entry.name.startsWith('.staging-') || entry.name.startsWith('.gc-')) {
          try {
            const stat = fs.statSync(full);
            if (Date.now() - stat.mtimeMs >= stagingMaxAgeMs) {
              result.removedStagingDirs.push(full);
              if (!dryRun) fs.rmSync(full, { recursive: true, force: true });
            }
          } catch {
            // Non-fatal temp cleanup.
          }
          continue;
        }
        if (!entry.name.startsWith('pkg-')) continue;
        let versionEntries: fs.Dirent[] = [];
        try { versionEntries = fs.readdirSync(full, { withFileTypes: true }); } catch { continue; }
        for (const versionEntry of versionEntries) {
          if (!versionEntry.isDirectory()) continue;
          const dir = path.join(full, versionEntry.name);
          if (!recordedRoots.has(dir)) {
            result.skipped.push({ path: dir, reason: 'unrecorded-version-directory' });
          }
        }
      }
    }
  } catch {
    // GC temp cleanup must not fail the operation.
  }
  return result;
}
