import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = ensureStandaloneDeps(process.cwd());
  console.log(
    `[standalone-deps] Checked ${result.packages} package(s), copied ${result.copiedFiles} missing file(s)`,
  );
}
