import { copyPreviewNativeBinding } from './copy-preview-native-binding.mjs';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

// Next's standalone output omits public assets and static chunks. Electron's
// packager also includes them, but standalone smoke tests and direct runs need
// the same files before packaging.
for (const [source, destination] of [
  ['public', '.next/standalone/public'],
  ['.next/static', '.next/standalone/.next/static'],
]) {
  if (!existsSync(source)) throw new Error(`Standalone asset directory is missing: ${source}`);
  mkdirSync(path.dirname(destination), { recursive: true });
  cpSync(source, destination, { recursive: true });
}

if (copyPreviewNativeBinding(process.cwd(), '.next/standalone')) {
  console.log('Copied scoped preview binding into standalone output');
} else {
  const message = 'Scoped preview binding is unavailable on this platform';
  const enabled = process.env.NEXT_PUBLIC_UNIFIED_PREVIEW
    ?? (process.platform === 'darwin' || process.platform === 'win32' ? '1' : '0');
  if (enabled === '1') throw new Error(message);
  console.warn(message);
}
