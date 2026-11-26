import fs from 'node:fs';
import path from 'node:path';

/** Only the production binding is eligible for the standalone server. */
export function copyPreviewNativeBinding(projectRoot, standaloneRoot, platform = process.platform) {
  if (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') return false;
  const relative = path.join('native', 'build', 'Release', 'preview_scoped.node');
  const source = path.join(projectRoot, relative);
  if (!fs.existsSync(source)) throw new Error(`Missing scoped preview binding: ${source}`);
  const destination = path.join(standaloneRoot, relative);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
  return true;
}
