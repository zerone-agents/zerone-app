import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

if (process.platform !== 'darwin' && process.platform !== 'linux') {
  const message = `Scoped preview file access is not implemented for ${process.platform}.`;
  if (process.argv.includes('--skip-unsupported') && process.env.NEXT_PUBLIC_TEST_UNIFIED_PREVIEW !== '1') console.warn(message);
  else { console.error(message); process.exitCode = 1; }
} else {
  const require = createRequire(import.meta.url);
  const nodeGyp = require.resolve('node-gyp/bin/node-gyp.js');
  const child = spawn(process.execPath, [nodeGyp, 'rebuild', '--directory', path.resolve('native')], { stdio: 'inherit' });
  child.on('error', error => { console.error('Native preview build failed:', error.message); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
}
