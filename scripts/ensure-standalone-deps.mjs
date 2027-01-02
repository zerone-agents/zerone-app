import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isNestedNodeModulesTarget, removePathOrLink, writePortableShim } from './after-pack.mjs';

/**
 * Packages whose Next.js Turbopack NFT traces are incomplete and therefore
 * fail when loaded detached from the repository source tree.
 */
const DEFAULT_PACKAGES = [
  { name: 'discord.js', recursive: true },
  { name: 'pdfjs-dist', recursive: false, includeEntries: ['package.json', 'build', 'legacy'] },
  { name: 'oniguruma-to-es', recursive: true },
  { name: 'ws', recursive: false },
];

function shouldSkipDependency(depName) {
  return depName.startsWith('@types/') || depName === 'undici-types';
}

function shouldCopyFile(sourcePath) {
  const base = path.basename(sourcePath);
  if (base.endsWith('.map')) return false;
  return true;
}

/**
 * Resolve a package directory by walking up ancestor `node_modules` folders,
 * matching Node's resolution rules without relying on package `exports`
 * exposing `./package.json`.
 */
function resolvePackageDir(pkgName, fromDir) {
  let current = path.resolve(fromDir);
  while (true) {
    const candidate = path.join(current, 'node_modules', pkgName);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return fs.realpathSync(candidate);
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function copyMissingTree(srcDir, dstDir, includeEntries) {
  let copiedFiles = 0;
  const copyEntry = (src, dst) => {
    const stat = fs.lstatSync(src);
    if (stat.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      for (const entry of fs.readdirSync(src)) {
        if (entry === 'node_modules') continue;
        copyEntry(path.join(src, entry), path.join(dst, entry));
      }
      return;
    }
    if (!shouldCopyFile(src)) return;
    if (fs.existsSync(dst)) return;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { dereference: true });
    copiedFiles += 1;
  };

  if (includeEntries) {
    fs.mkdirSync(dstDir, { recursive: true });
    for (const rel of includeEntries) {
      const src = path.join(srcDir, rel);
      if (!fs.existsSync(src)) continue;
      copyEntry(src, path.join(dstDir, rel));
    }
    return copiedFiles;
  }

  copyEntry(srcDir, dstDir);
  return copiedFiles;
}

function readPackageJson(pkgDir) {
  return JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
}

/**
 * Copy missing files and runtime dependencies for packages whose Next.js
 * standalone NFT traces are incomplete.
 */
export function ensureStandaloneDeps(
  projectRoot,
  standaloneOutput = path.join(projectRoot, '.next', 'standalone'),
  specs = DEFAULT_PACKAGES,
) {
  const rootReal = fs.realpathSync(projectRoot);
  const rootNodeModules = path.join(rootReal, 'node_modules');
  const standaloneNodeModules = path.join(standaloneOutput, 'node_modules');
  if (!fs.existsSync(rootNodeModules) || !fs.existsSync(standaloneNodeModules)) {
    return { packages: 0, copiedFiles: 0 };
  }

  const visited = new Set();
  let copiedFiles = 0;

  const visit = (pkgDir, recursive, includeEntries) => {
    if (visited.has(pkgDir)) return;
    visited.add(pkgDir);

    const relFromRootModules = path.relative(rootNodeModules, pkgDir);
    if (relFromRootModules.startsWith('..') || path.isAbsolute(relFromRootModules)) {
      return;
    }

    const dstDir = path.join(standaloneNodeModules, relFromRootModules);
    copiedFiles += copyMissingTree(pkgDir, dstDir, includeEntries);

    if (!recursive) return;
    const pkg = readPackageJson(pkgDir);
    for (const depName of Object.keys(pkg.dependencies ?? {})) {
      if (shouldSkipDependency(depName)) continue;
      const depDir = resolvePackageDir(depName, pkgDir);
      if (depDir) {
        visit(depDir, true);
      }
    }
  };

  for (const spec of specs) {
    const pkgDir = resolvePackageDir(spec.name, rootReal);
    if (!pkgDir) continue;
    visit(pkgDir, spec.recursive, spec.includeEntries);
  }

  return { packages: visited.size, copiedFiles };
}

function isInsideDir(baseDir, candidatePath) {
  const rel = path.relative(baseDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function listHashedEntryPaths(modulesDir) {
  const entries = [];
  for (const entry of fs.readdirSync(modulesDir, { withFileTypes: true })) {
    const fullPath = path.join(modulesDir, entry.name);
    if (entry.name.startsWith('@') && (entry.isDirectory() || entry.isSymbolicLink())) {
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
        for (const scoped of fs.readdirSync(fullPath)) {
          if (/^[a-z0-9._-]+-[0-9a-f]{16}$/i.test(scoped)) {
            entries.push({
              label: `${entry.name}/${scoped}`,
              fullPath: path.join(fullPath, scoped),
            });
          }
        }
        continue;
      }
    }
    if (/^[a-z0-9._-]+-[0-9a-f]{16}$/i.test(entry.name)) {
      entries.push({ label: entry.name, fullPath });
    }
  }
  return entries;
}

function copyDirAtomic(sourceDir, targetPath) {
  const tempPath = `${targetPath}.tmp-remap-${process.pid}`;
  removePathOrLink(tempPath);
  try {
    fs.cpSync(sourceDir, tempPath, { recursive: true, dereference: true });
    removePathOrLink(targetPath);
    fs.renameSync(tempPath, targetPath);
  } finally {
    removePathOrLink(tempPath);
  }
}

/**
 * Remap Next.js hashed external entries under `.next/standalone/.next/node_modules`
 * when Turbopack created symlinks/junctions pointing back to `<projectRoot>/node_modules/...`
 * (common on Windows). Verifies the corresponding package exists inside
 * `.next/standalone/node_modules` with matching `name` and `version`, then replaces
 * the external link with a self-contained portable mapping:
 * - POSIX: relative directory symlink into `standalone/node_modules/...`
 * - Windows: relative re-export shim for nested targets (preserving sibling deps
 *   like `@shikijs/*@4.3.1`), or real directory copy for top-level targets.
 */
export function remapStandaloneHashedEntries(
  projectRoot,
  standaloneOutput = path.join(projectRoot, '.next', 'standalone'),
  { platform = process.platform } = {},
) {
  const hashedDir = path.join(standaloneOutput, '.next', 'node_modules');
  const standaloneNodeModules = path.join(standaloneOutput, 'node_modules');
  if (!fs.existsSync(hashedDir) || !fs.existsSync(standaloneNodeModules)) {
    return 0;
  }

  const rootReal = fs.realpathSync(projectRoot);
  const rootNodeModulesReal = fs.realpathSync(path.join(rootReal, 'node_modules'));
  const standaloneReal = fs.realpathSync(standaloneOutput);
  let remapped = 0;

  for (const { label, fullPath } of listHashedEntryPaths(hashedDir)) {
    const lstat = fs.lstatSync(fullPath);
    if (!lstat.isSymbolicLink()) continue;

    let realTarget;
    try {
      realTarget = fs.realpathSync(fullPath);
    } catch (err) {
      throw new Error(
        `[standalone-deps] Broken hashed entry symlink: ${label} (${err && err.code ? err.code : String(err)})`,
      );
    }

    // Already inside standalone: leave POSIX relative symlinks alone; on Windows
    // replace nested internal junctions with portable relative shims.
    if (isInsideDir(standaloneReal, realTarget)) {
      if (platform === 'win32' && isNestedNodeModulesTarget(realTarget)) {
        if (!writePortableShim(fullPath, realTarget)) {
          throw new Error(`[standalone-deps] Failed to create portable shim for ${label}`);
        }
        remapped += 1;
      }
      continue;
    }

    // Only remap links pointing into `<projectRoot>/node_modules/`.
    // Leave other external links untouched so check:standalone-loads rejects them.
    if (!isInsideDir(rootNodeModulesReal, realTarget)) {
      continue;
    }

    const relFromRootModules = path.relative(rootNodeModulesReal, realTarget);
    const standaloneTarget = path.join(standaloneNodeModules, relFromRootModules);
    if (!fs.existsSync(path.join(standaloneTarget, 'package.json'))) {
      throw new Error(
        `[standalone-deps] Missing standalone target for ${label}: expected ${standaloneTarget}`,
      );
    }

    const sourcePkg = readPackageJson(realTarget);
    const targetPkg = readPackageJson(standaloneTarget);
    if (sourcePkg.name !== targetPkg.name || sourcePkg.version !== targetPkg.version) {
      throw new Error(
        `[standalone-deps] Package mismatch for ${label}: source=${sourcePkg.name}@${sourcePkg.version}, standalone=${targetPkg.name}@${targetPkg.version}`,
      );
    }

    if (platform === 'win32') {
      if (isNestedNodeModulesTarget(standaloneTarget)) {
        if (!writePortableShim(fullPath, standaloneTarget)) {
          throw new Error(`[standalone-deps] Failed to create portable shim for ${label}`);
        }
      } else {
        copyDirAtomic(standaloneTarget, fullPath);
      }
    } else {
      const relLink = path.relative(path.dirname(fullPath), standaloneTarget);
      removePathOrLink(fullPath);
      fs.symlinkSync(relLink, fullPath, 'dir');
    }
    remapped += 1;
  }

  return remapped;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = ensureStandaloneDeps(process.cwd());
  console.log(
    `[standalone-deps] Checked ${result.packages} package(s), copied ${result.copiedFiles} missing file(s)`,
  );
}
