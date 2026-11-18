import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

export const PREVIEW_SUPPORTED_PLATFORMS = new Set(['darwin', 'linux', 'win32']);

/** Pure decision used by tests: is the platform supported, is preview enabled by default. */
export function resolvePreviewBuildPlan(platform = process.platform, env = process.env) {
  const enabled = env.NEXT_PUBLIC_UNIFIED_PREVIEW
    ?? (platform === 'darwin' || platform === 'win32' ? '1' : '0');
  return { supported: PREVIEW_SUPPORTED_PLATFORMS.has(platform), enabled: enabled === '1' };
}

const plan = resolvePreviewBuildPlan();
if (!plan.supported) {
  const message = `Scoped preview file access is not implemented for ${process.platform}.`;
  if (process.argv.includes('--skip-unsupported') && !plan.enabled) console.warn(message);
  else { console.error(message); process.exitCode = 1; }
} else {
  const require = createRequire(import.meta.url);
  const nodeGyp = require.resolve('node-gyp/bin/node-gyp.js');
  const child = spawn(process.execPath, [nodeGyp, 'rebuild', '--directory', path.resolve('native')], { stdio: 'inherit' });
  const guide = process.platform === 'win32'
    ? 'Building the scoped preview binding on Windows requires Visual Studio 2022 (or Build Tools) with the "Desktop development with C++" workload.'
    : '';
  child.on('error', error => { console.error('Native preview build failed:', error.message); if (guide) console.error(guide); process.exitCode = 1; });
  child.on('exit', code => { if (code !== 0 && guide) console.error(guide); process.exitCode = code ?? 1; });
}
