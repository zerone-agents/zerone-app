import fs from 'node:fs';
import path from 'node:path';
import { getGlobalSkillsDir, getZeroneSkillsDir } from './skill-scanner';
import { getManagedSkillPackagesDir } from './managed-skill-storage';

export type SkillInstallation = { dir: string; source: 'cloud' | 'global' | 'zerone' | 'managed' };

// Only a top-level installation below a known skill root may be removed.
// Never derive a deletion path from a route parameter or a client-supplied ID.
export function locateSkillInstallation(file: string | undefined, cloud: boolean): SkillInstallation | undefined {
  if (!file) return;
  {
    const managedRoot = getManagedSkillPackagesDir();
    const relative = path.relative(managedRoot, file);
    const [packageId, versionId, root, folder, child] = relative.split(path.sep);
    if (packageId && versionId && root === 'root' && folder && child
      && packageId !== '..' && versionId !== '..' && folder !== '..' && !path.isAbsolute(relative)) {
      return {
        dir: path.join(managedRoot, packageId, versionId, 'root'),
        source: 'managed',
      };
    }
  }
  for (const [root, source] of [
    [getGlobalSkillsDir(), 'global'], [getZeroneSkillsDir(), cloud ? 'cloud' : 'zerone'],
  ] as const) {
    const relative = path.relative(root, file);
    const [folder, child] = relative.split(path.sep);
    if (!child || folder === '..' || path.isAbsolute(relative)) continue;
    return { dir: path.join(root, folder), source };
  }
}

export function skillTargetId({ dir, source }: SkillInstallation) {
  const stat = fs.lstatSync(dir, { bigint: true, throwIfNoEntry: false });
  if (!stat || (!stat.isDirectory() && !stat.isSymbolicLink())) return;
  return JSON.stringify([source, path.basename(dir), String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]);
}

// Pre-identity installations remain discoverable, but only an exact match
// permits unattended replacement. A different directory is a local copy.
export function cloudDirectoryState(record: { skillName: string; installationId: string | null }) {
  const dir = path.join(getZeroneSkillsDir(), record.skillName);
  const id = skillTargetId({ dir, source: 'cloud' });
  if (!id) return 'missing';
  if (!record.installationId || record.installationId === 'unverified:' + id) return 'legacy';
  return id === record.installationId ? 'owned' : 'replaced';
}

export function isCloudDirectory(record: Parameters<typeof cloudDirectoryState>[0]) {
  const state = cloudDirectoryState(record);
  return state === 'owned' || state === 'legacy';
}

// Old version installs wrote only this marker. It restricts automatic loading,
// but is never proof of ownership for an unattended overwrite.
export function readSkillVersion(name: string): string | undefined {
  if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) return;
  const dir = path.join(getZeroneSkillsDir(), name);
  const marker = path.join(dir, '.version');
  try {
    if (!fs.lstatSync(dir).isDirectory()) return;
    const stat = fs.lstatSync(marker, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 256) return;
    const value = fs.readFileSync(marker, 'utf8').trim();
    return value && !/[\r\n]/.test(value) ? value : undefined;
  } catch {
    return;
  }
}
