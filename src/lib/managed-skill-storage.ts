import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SkillRegistry, loadSkillsFromFilesystem } from '@zerone-agent/agent-sdk';
import { resolveDataDirectory } from './data-directory';

export const MANAGED_SKILL_PACKAGES_DIR = 'skill-packages';

/** Application-owned immutable version storage, separate from user skill dirs. */
export function getManagedSkillPackagesDir(): string {
  return path.join(resolveDataDirectory(), MANAGED_SKILL_PACKAGES_DIR);
}

export function resolveManagedRootPath(rootPath: string): string | undefined {
  const packagesDir = getManagedSkillPackagesDir();
  const resolved = path.resolve(packagesDir, rootPath);
  const relative = path.relative(packagesDir, resolved);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return;
  return resolved;
}

export function managedVersionRootPath(packageId: string, versionId: string): string {
  return path.join(getManagedSkillPackagesDir(), packageId, versionId, 'root');
}

export function managedStagingDir(): string {
  return path.join(getManagedSkillPackagesDir(), `.staging-${randomUUID()}`);
}

export function portableSkillLinks(root: string, dir = root, realRoot = fs.realpathSync(root)): boolean {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory() && !portableSkillLinks(root, file, realRoot)) return false;
    if (!entry.isSymbolicLink()) continue;
    const target = fs.readlinkSync(file);
    if (path.isAbsolute(target)) return false;
    try {
      // Compare lexical targets with lexical root, and canonical targets with
      // canonical root (macOS /var -> /private/var must not look like an escape).
      for (const [base, resolved] of [
        [path.resolve(root), path.resolve(dir, target)],
        [realRoot, fs.realpathSync(file)],
      ]) {
        const relative = path.relative(base, resolved);
        if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

/** Validate declarations from the final published root using the same SDK scan path as discovery. */
export async function validateManagedSkillRoot(root: string): Promise<{
  declarations: string[];
  commands: string[];
} | undefined> {
  if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
  if (!portableSkillLinks(root)) return;
  const registry = new SkillRegistry();
  let errors: unknown[];
  try {
    ({ errors } = await loadSkillsFromFilesystem(process.cwd(), ['user'], {
      extraUserSkillDirs: [root],
    }, registry));
  } catch {
    return;
  }
  const inRoot = (file: string | undefined) => !!file
    && (path.resolve(file) === path.resolve(root) || path.resolve(file).startsWith(path.resolve(root) + path.sep));
  const skills = registry.getAll().filter(skill => inRoot(skill.location));
  const scopedErrors = errors.filter((error) => {
    const errorPath = (error as NodeJS.ErrnoException | undefined)?.path;
    return !errorPath || inRoot(errorPath);
  });
  if (scopedErrors.length || !skills.length) return;
  return {
    declarations: [...new Set(skills.map(skill => skill.name))],
    commands: [...new Set(skills.flatMap(skill => [skill.name, ...(skill.aliases ?? [])]))],
  };
}
