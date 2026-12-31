import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import net from 'node:net';
import electron from 'electron';

if (process.env.ZERONE_DEV_PROFILE && process.env.ZERONE_DATA_DIR) {
  execFileSync(electron, ['--import', 'tsx', 'scripts/init-dev-session-store.ts'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'inherit',
  });
}

// The dev server and Electron must share fresh, independent credentials for each launch.
const mainControlPort = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    server.close(() => resolve(port));
  });
});
const env = {
  ...process.env,
  ZERONE_CRON_SHUTDOWN_TOKEN: randomBytes(32).toString('hex'),
  ZERONE_PREVIEW_REQUEST_CREDENTIAL: randomBytes(32).toString('hex'),
  ZERONE_MAIN_CONTROL_TOKEN: randomBytes(32).toString('hex'),
  ZERONE_MAIN_CONTROL_PORT: String(mainControlPort),
};
const child = spawn(process.execPath, [
  path.resolve('node_modules/concurrently/dist/bin/concurrently.js'),
  '-k', 'npm run dev', 'wait-on http://localhost:3000 && electron .',
], { env, stdio: 'inherit' });

child.on('error', error => { console.error('Failed to start Electron development processes:', error.message); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
