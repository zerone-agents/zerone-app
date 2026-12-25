import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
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

export function isManagedRootUsable(rootPath: string): { usable: boolean; root?: string } {
  const root = resolveManagedRootPath(rootPath);
  if (!root) return { usable: false };
  const usable = !!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory();
  return { usable, root };
}

export function managedVersionRootPath(packageId: string, versionId: string): string {
  return path.join(getManagedSkillPackagesDir(), packageId, versionId, 'root');
}

export function managedStagingDir(): string {
  return path.join(getManagedSkillPackagesDir(), `.staging-${randomUUID()}`);
}

/**
 * Stable content hash of a skill directory tree. Includes relative paths,
 * entry types, file bytes and symlink targets, but not mtimes or the root
 * directory name, so identical content moved between staging/final roots
 * keeps the same hash.
 */
export function hashSkillTree(root: string): string {
  const hash = createHash('sha256');
  const visit = (dir: string, relativeDir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) {
        hash.update(`L\0${relative}\0${fs.readlinkSync(absolute)}\0`);
      } else if (stat.isDirectory()) {
        hash.update(`D\0${relative}\0`);
        visit(absolute, relative);
      } else if (stat.isFile()) {
        hash.update(`F\0${relative}\0`);
        hash.update(fs.readFileSync(absolute));
        hash.update('\0');
      } else {
        hash.update(`O\0${relative}\0`);
      }
    }
  };
  visit(root, '');
  return hash.digest('hex');
}

export function isValidSkillName(name: unknown): name is string {
  return typeof name === 'string' && !!name && name !== '.' && name !== '..' && !/[/\\]/.test(name);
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
      // Reject relative === '' as well so `<name>/link -> ..` cannot target the root itself.
      for (const [base, resolved] of [
        [path.resolve(root), path.resolve(dir, target)],
        [realRoot, fs.realpathSync(file)],
      ]) {
        const relative = path.relative(base, resolved);
        if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
          return false;
        }
      }
    } catch {
      return false;
    }
  }
  return true;
}

export async function extractSkillArchive(
  zipBuffer: Buffer,
  stagingDir: string,
  destination: string,
  version?: string,
): Promise<boolean> {
  const extracted = path.join(stagingDir, 'extracted');
  fs.mkdirSync(extracted, { recursive: true });
  const archive = path.join(stagingDir, 'package.zip');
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
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  // errorOnExist requires a fresh destination even for the root directory.
  fs.cpSync(source, destination, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true });
  if (version) {
    const marker = path.join(destination, '.version');
    fs.rmSync(marker, { force: true });
    fs.writeFileSync(marker, version, { flag: 'wx' });
  }
  return true;
}

/**
 * Validate declarations from the final published root in complete isolation
 * from user skill directories (`~/.agents/skills`), so an unrelated broken
 * local skill can never block managed package publishing.
 */
export async function validateManagedSkillRoot(root: string): Promise<{
  declarations: string[];
  commands: string[];
} | undefined> {
  if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-validate-root-'));
  try {
    const linkDir = path.join(tmpProject, '.agents', 'skills');
    fs.mkdirSync(path.dirname(linkDir), { recursive: true });
    fs.symlinkSync(root, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    const registry = new SkillRegistry();
    const { errors } = await loadSkillsFromFilesystem(tmpProject, ['project'], undefined, registry);
    const skills = registry.getAll();
    if (errors.length || !skills.length) return;
    return {
      declarations: [...new Set(skills.map(skill => skill.name))],
      commands: [...new Set(skills.flatMap(skill => [skill.name, ...(skill.aliases ?? [])]))],
    };
  } catch {
    return;
  } finally {
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
}
