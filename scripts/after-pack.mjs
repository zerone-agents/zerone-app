import fs from 'node:fs';
import path from 'node:path';

import { fixNodePtyPermissions } from './fix-node-pty-permissions.mjs';

function findNodePtyDirectories(directory) {
  if (!fs.existsSync(directory)) return [];

  const packageDirs = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;

    const entryPath = path.join(directory, entry.name);
    if (entry.name === 'node-pty' && path.basename(directory) === 'node_modules') {
      packageDirs.push(entryPath);
      continue;
    }
    packageDirs.push(...findNodePtyDirectories(entryPath));
  }
  return packageDirs;
}

function listStandaloneNextModuleEntries(nodeModulesDir) {
  const entries = [];
  for (const entry of fs.readdirSync(nodeModulesDir, { withFileTypes: true })) {
    if (entry.name.startsWith('@') && (entry.isDirectory() || entry.isSymbolicLink())) {
      const scopeDir = path.join(nodeModulesDir, entry.name);
      if (fs.existsSync(scopeDir) && fs.statSync(scopeDir).isDirectory()) {
        for (const scoped of fs.readdirSync(scopeDir)) {
          entries.push(`${entry.name}/${scoped}`);
        }
        continue;
      }
    }
    entries.push(entry.name);
  }
  return entries;
}

function isInsideDir(baseDir, candidatePath) {
  const rel = path.relative(baseDir, candidatePath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function removePathOrLink(targetPath) {
  try {
    if (fs.lstatSync(targetPath).isSymbolicLink()) {
      fs.unlinkSync(targetPath);
      return;
    }
  } catch (err) {
    if (err && err.code === 'ENOENT') return;
  }
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function materializeExternalLink(targetPath, realTarget) {
  const tempPath = `${targetPath}.tmp-materialize-${process.pid}`;
  removePathOrLink(tempPath);
  try {
    fs.cpSync(realTarget, tempPath, { recursive: true, dereference: true });
    removePathOrLink(targetPath);
    fs.renameSync(tempPath, targetPath);
  } finally {
    removePathOrLink(tempPath);
  }
}

export function isNestedNodeModulesTarget(targetPath) {
  const normalized = targetPath.split(path.sep).join('/');
  return /\/node_modules\/.*\/node_modules\//.test(normalized);
}

export function writePortableShim(targetPath, packagedTarget) {
  const pkgPath = path.join(packagedTarget, 'package.json');
  if (!fs.existsSync(pkgPath)) return false;

  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const relToTarget = path.relative(targetPath, packagedTarget).split(path.sep).join('/');
  const isEsm = pkg.type === 'module' || (typeof pkg.main === 'string' && pkg.main.endsWith('.mjs'));
  const mainRel = typeof pkg.main === 'string' ? pkg.main.replace(/^\.\//, '') : (isEsm ? 'index.mjs' : 'index.js');

  const tempPath = `${targetPath}.tmp-shim-${process.pid}`;
  removePathOrLink(tempPath);
  try {
    fs.mkdirSync(tempPath, { recursive: true });
    if (isEsm) {
      const targetEntry = `${relToTarget}/${mainRel}`;
      const shimContent = fs.readFileSync(path.join(packagedTarget, mainRel), 'utf8');
      const lines = [`export * from ${JSON.stringify(targetEntry)};`];
      if (/\bexport\s+default\b/.test(shimContent)) {
        lines.push(`export { default } from ${JSON.stringify(targetEntry)};`);
      }
      fs.writeFileSync(path.join(tempPath, 'index.mjs'), `${lines.join('\n')}\n`);
      fs.writeFileSync(
        path.join(tempPath, 'package.json'),
        JSON.stringify({
          name: pkg.name,
          version: pkg.version,
          type: 'module',
          main: './index.mjs',
        }, null, 2),
      );
    } else {
      fs.writeFileSync(
        path.join(tempPath, 'index.js'),
        `module.exports = require(${JSON.stringify(`${relToTarget}/${mainRel}`)});\n`,
      );
      fs.writeFileSync(
        path.join(tempPath, 'package.json'),
        JSON.stringify({
          name: pkg.name,
          version: pkg.version,
          main: './index.js',
        }, null, 2),
      );
    }
    removePathOrLink(targetPath);
    fs.renameSync(tempPath, targetPath);
    return true;
  } finally {
    removePathOrLink(tempPath);
  }
}

export function relinkInsideStandalone(
  targetPath,
  sourceStandaloneDir,
  packagedStandaloneDir,
  realTarget,
  platform = process.platform,
) {
  if (!isInsideDir(sourceStandaloneDir, realTarget)) return false;
  const relFromStandalone = path.relative(sourceStandaloneDir, realTarget);
  const packagedTarget = path.join(packagedStandaloneDir, relFromStandalone);
  if (!fs.existsSync(packagedTarget)) return false;

  if (platform === 'win32') {
    // Windows junctions encode absolute paths and break when the app moves.
    // For nested node_modules targets (e.g. @lobehub/ui/node_modules/shiki),
    // write a zero-symlink relative re-export shim so nested sibling deps
    // keep resolving accurately after relocation without admin privileges.
    if (isNestedNodeModulesTarget(packagedTarget)) {
      return writePortableShim(targetPath, packagedTarget);
    }
    return false;
  }

  const linkValue = path.relative(path.dirname(targetPath), packagedTarget);
  removePathOrLink(targetPath);
  fs.symlinkSync(linkValue, targetPath, 'dir');
  return true;
}

export function verifyStandaloneNextNodeModules(projectDir, resourcesDir, { platform = process.platform } = {}) {
  const sourceStandaloneDir = path.join(projectDir, '.next/standalone');
  const sourceDir = path.join(sourceStandaloneDir, '.next/node_modules');
  if (!fs.existsSync(sourceDir)) return [];

  const sourceEntries = listStandaloneNextModuleEntries(sourceDir);
  if (sourceEntries.length === 0) return [];

  const packagedStandaloneDir = path.join(resourcesDir, 'standalone');
  const targetDir = path.join(packagedStandaloneDir, '.next/node_modules');
  const resourcesReal = fs.existsSync(resourcesDir) ? fs.realpathSync(resourcesDir) : path.resolve(resourcesDir);
  const sourceStandaloneReal = fs.existsSync(sourceStandaloneDir)
    ? fs.realpathSync(sourceStandaloneDir)
    : path.resolve(sourceStandaloneDir);
  const missing = [];

  for (const entry of sourceEntries) {
    const targetPath = path.join(targetDir, entry);
    if (!fs.existsSync(targetPath)) {
      missing.push(entry);
      continue;
    }

    const lstat = fs.lstatSync(targetPath);
    const realTarget = fs.realpathSync(targetPath);
    if (!isInsideDir(resourcesReal, realTarget)) {
      if (lstat.isSymbolicLink()) {
        // Windows Junction / external symlink copied verbatim by builder-util:
        // prefer portable relinking (relative symlink on POSIX, relative
        // re-export shim for nested targets on Windows) to preserve nested
        // node_modules resolution (e.g. @lobehub/ui/node_modules/shiki),
        // otherwise dereference into a self-contained directory inside the bundle.
        if (!relinkInsideStandalone(targetPath, sourceStandaloneReal, packagedStandaloneDir, realTarget, platform)) {
          materializeExternalLink(targetPath, realTarget);
        }
      } else {
        throw new Error(
          `[after-pack] Packaged entry escapes resourcesDir: ${entry} -> ${realTarget}`,
        );
      }
    }

    const finalReal = fs.realpathSync(targetPath);
    if (!fs.existsSync(finalReal) || !isInsideDir(resourcesReal, finalReal)) {
      throw new Error(
        `[after-pack] Packaged entry still resolves outside resourcesDir: ${entry} -> ${finalReal}`,
      );
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `[after-pack] Missing ${missing.length} entry/entries in standalone/.next/node_modules: ${missing.join(', ')}`,
    );
  }
  return sourceEntries;
}

export default function afterPack(context) {
  const projectDir = context.packager?.info?.projectDir ?? process.cwd();
  const resourcesDir = context.electronPlatformName === 'darwin'
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources');
  verifyStandaloneNextNodeModules(projectDir, resourcesDir, {
    platform: context.electronPlatformName,
  });

  if (context.electronPlatformName !== 'darwin') return;

  let repaired = 0;
  for (const packageDir of findNodePtyDirectories(context.appOutDir)) {
    repaired += fixNodePtyPermissions(packageDir, context.electronPlatformName);
  }

  if (repaired > 0) {
    console.log(`[node-pty] Repaired execute permissions on ${repaired} packaged spawn-helper file(s)`);
  }
}
