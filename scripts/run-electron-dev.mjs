import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import electron from 'electron';

if (process.env.ZERONE_DEV_PROFILE && process.env.ZERONE_DATA_DIR) {
  execFileSync(electron, ['--import', 'tsx', 'scripts/init-dev-session-store.ts'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'inherit',
  });
}

// The dev server and Electron must share a fresh token. Neither command prints it.
const env = { ...process.env, ZERONE_PREVIEW_REQUEST_CREDENTIAL: randomBytes(32).toString('hex') };
const child = spawn(process.execPath, [
  path.resolve('node_modules/concurrently/dist/bin/concurrently.js'),
  '-k', 'npm run dev', 'wait-on http://localhost:3000 && electron .',
], { env, stdio: 'inherit' });

child.on('error', error => { console.error('Failed to start Electron development processes:', error.message); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
