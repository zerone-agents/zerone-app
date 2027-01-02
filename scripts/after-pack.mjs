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

function removePathOrLink(targetPath) {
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

function relinkInsideStandalone(targetPath, sourceStandaloneDir, packagedStandaloneDir, realTarget) {
  if (!isInsideDir(sourceStandaloneDir, realTarget)) return false;
  const relFromStandalone = path.relative(sourceStandaloneDir, realTarget);
  const packagedTarget = path.join(packagedStandaloneDir, relFromStandalone);
  if (!fs.existsSync(packagedTarget)) return false;

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const linkValue = process.platform === 'win32'
    ? packagedTarget
    : path.relative(path.dirname(targetPath), packagedTarget);
  removePathOrLink(targetPath);
  fs.symlinkSync(linkValue, targetPath, linkType);
  return true;
}

export function verifyStandaloneNextNodeModules(projectDir, resourcesDir) {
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
        // prefer relinking to the corresponding path inside resources/standalone
        // to preserve nested node_modules resolution (e.g. @lobehub/ui/node_modules/shiki),
        // otherwise dereference into a self-contained directory inside the bundle.
        if (!relinkInsideStandalone(targetPath, sourceStandaloneReal, packagedStandaloneDir, realTarget)) {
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
  verifyStandaloneNextNodeModules(projectDir, resourcesDir);

  if (context.electronPlatformName !== 'darwin') return;

  let repaired = 0;
  for (const packageDir of findNodePtyDirectories(context.appOutDir)) {
    repaired += fixNodePtyPermissions(packageDir, context.electronPlatformName);
  }

  if (repaired > 0) {
    console.log(`[node-pty] Repaired execute permissions on ${repaired} packaged spawn-helper file(s)`);
  }
}
