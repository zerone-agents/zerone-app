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

export function verifyStandaloneNextNodeModules(projectDir, resourcesDir) {
  const sourceDir = path.join(projectDir, '.next/standalone/.next/node_modules');
  if (!fs.existsSync(sourceDir)) return [];

  const sourceEntries = listStandaloneNextModuleEntries(sourceDir);
  if (sourceEntries.length === 0) return [];

  const targetDir = path.join(resourcesDir, 'standalone/.next/node_modules');
  const missing = sourceEntries.filter((entry) => !fs.existsSync(path.join(targetDir, entry)));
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
