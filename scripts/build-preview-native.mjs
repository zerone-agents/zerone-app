import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const PREVIEW_SUPPORTED_PLATFORMS = new Set(['darwin', 'linux', 'win32']);

/**
 * Pure decision used by tests: is the platform supported, is preview enabled by default.
 * @param {string} [platform]
 * @param {Record<string, string | undefined>} [env]
 */
export function resolvePreviewBuildPlan(platform = process.platform, env = process.env) {
  const enabled = env.NEXT_PUBLIC_UNIFIED_PREVIEW
    ?? (platform === 'darwin' || platform === 'win32' ? '1' : '0');
  return { supported: PREVIEW_SUPPORTED_PLATFORMS.has(platform), enabled: enabled === '1' };
}

/**
 * Runs the native build. Kept out of module evaluation on purpose: importing
 * this file from a test must never trigger a node-gyp rebuild in the repo.
 */
export function runPreviewNativeBuild({ platform = process.platform, argv = process.argv, env = process.env } = {}) {
  const plan = resolvePreviewBuildPlan(platform, env);
  if (!plan.supported) {
    const message = `Scoped preview file access is not implemented for ${platform}.`;
    if (argv.includes('--skip-unsupported') && !plan.enabled) { console.warn(message); return Promise.resolve(0); }
    console.error(message);
    return Promise.resolve(1);
  }
  const require = createRequire(import.meta.url);
  const nodeGyp = require.resolve('node-gyp/bin/node-gyp.js');
  const guide = platform === 'win32'
    ? 'Building the scoped preview binding on Windows requires Visual Studio 2022 (or Build Tools) with the "Desktop development with C++" workload.'
    : '';
  return new Promise(resolve => {
    const child = spawn(process.execPath, [nodeGyp, 'rebuild', '--directory', path.resolve('native'),
      ...(platform === 'darwin' && argv.includes('--dev-web-auth') ? ['--', '-Ddev_web_auth=1'] : []),
    ], { stdio: 'inherit', env });
    child.on('error', error => { console.error('Native preview build failed:', error.message); if (guide) console.error(guide); resolve(1); });
    child.on('exit', code => { if (code !== 0 && guide) console.error(guide); resolve(code ?? 1); });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runPreviewNativeBuild();
}
