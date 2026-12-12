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

export default function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;

  let repaired = 0;
  for (const packageDir of findNodePtyDirectories(context.appOutDir)) {
    repaired += fixNodePtyPermissions(packageDir, context.electronPlatformName);
  }

  if (repaired > 0) {
    console.log(`[node-pty] Repaired execute permissions on ${repaired} packaged spawn-helper file(s)`);
  }
}
