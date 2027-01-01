import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

export default function beforeBuild({ platform, arch, appDir }) {
  if (platform.nodeName !== 'win32' || arch !== 'x64') return true;

  // These packages ship native binaries copied by extraResources. Rebuilding
  // node-pty from source would require the optional MSVC Spectre libraries.
  const binaries = [
    'node-pty/prebuilds/win32-x64/conpty.node',
    'node-pty/prebuilds/win32-x64/conpty_console_list.node',
    'node-pty/prebuilds/win32-x64/pty.node',
    'better-sqlite3/prebuilds/win32-x64.node',
  ];
  const sharpLib = path.join(appDir, 'node_modules/@img/sharp-win32-x64/lib');
  if (!existsSync(sharpLib) || !readdirSync(sharpLib).some(file => file.endsWith('.node'))) return true;
  return binaries.some(file => !existsSync(path.join(appDir, 'node_modules', file)));
}
