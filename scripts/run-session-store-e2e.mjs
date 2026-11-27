import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Build first so acceptance never accidentally exercises an older standalone.
// Even build-time module evaluation gets a disposable HOME and database root.
const directory = await mkdtemp(join(tmpdir(), 'zerone-sessionstore-build-'));
const env = { ...process.env, HOME: directory, USERPROFILE: directory, ZERONE_DATA_DIR: directory, NEXT_TELEMETRY_DISABLED: '1' };
let child;
async function run(args) {
  child = spawn(process.execPath, args, { env, stdio: 'inherit' });
  const [code, signal] = await once(child, 'exit');
  child = undefined;
  if (code !== 0) throw new Error(`Acceptance command failed (${signal ?? code})`);
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child?.kill(signal));
try {
  if (!process.env.npm_execpath) throw new Error('Run via npm run test:session-store:e2e');
  await run([process.env.npm_execpath, 'run', 'build']);
  await run([process.env.npm_execpath, 'run', 'electron:compile']);
  await run([resolve('node_modules/@playwright/test/cli.js'), 'test', '--config', 'playwright.session-store.config.ts', ...process.argv.slice(2)]);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
