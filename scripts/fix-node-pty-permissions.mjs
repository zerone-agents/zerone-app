import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function makeExecutable(helperPath) {
  if (!fs.existsSync(helperPath) || !fs.statSync(helperPath).isFile()) return 0;

  const mode = fs.statSync(helperPath).mode;
  if ((mode & 0o111) === 0o111) return 0;

  fs.chmodSync(helperPath, mode | 0o111);
  return 1;
}

export function fixNodePtyPermissions(packageDir, platform = process.platform) {
  if (platform !== 'darwin') return 0;

  let repaired = 0;

  const prebuildsDir = path.join(packageDir, 'prebuilds');
  if (fs.existsSync(prebuildsDir)) {
    for (const entry of fs.readdirSync(prebuildsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      repaired += makeExecutable(path.join(prebuildsDir, entry.name, 'spawn-helper'));
    }
  }

  repaired += makeExecutable(path.join(packageDir, 'build', 'Release', 'spawn-helper'));
  return repaired;
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedPath === import.meta.url) {
  const packageDir = fileURLToPath(new URL('../node_modules/node-pty', import.meta.url));
  const repaired = fixNodePtyPermissions(packageDir);
  if (repaired > 0) {
    console.log(`[node-pty] Repaired execute permissions on ${repaired} spawn-helper file(s)`);
  }
}
