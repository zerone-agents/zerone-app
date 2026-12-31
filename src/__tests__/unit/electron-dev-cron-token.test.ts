import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { consumeCronShutdownToken } from '../../../electron/cron-shutdown-token';
import { buildToolSubprocessEnv } from '../../lib/tool-subprocess-env';

const key = 'ZERONE_CRON_SHUTDOWN_TOKEN';

test('electron:dev supplies a fresh Cron token to both processes and main consumes it', () => {
  const launcher = readFileSync('scripts/run-electron-dev.mjs', 'utf8');
  const main = readFileSync('electron/main.ts', 'utf8');
  assert.match(launcher, /\.\.\.process\.env,\s*ZERONE_CRON_SHUTDOWN_TOKEN: randomBytes\(32\)\.toString\('hex'\)/);
  assert.match(main, /const cronShutdownToken = consumeCronShutdownToken\(process\.env, app\.isPackaged\)/);

  const server = { [key]: 'a'.repeat(64), ZERONE_PREVIEW_REQUEST_CREDENTIAL: 'b'.repeat(64) };
  const desktop = { ...server };
  assert.equal(consumeCronShutdownToken(desktop, false), server[key]);
  assert.equal(desktop[key], undefined);
  assert.equal(desktop.ZERONE_PREVIEW_REQUEST_CREDENTIAL, server.ZERONE_PREVIEW_REQUEST_CREDENTIAL);
  assert.equal(buildToolSubprocessEnv(server, '/bin')[key], undefined);
});

test('packaged main ignores inherited Cron tokens and rotates its own token', () => {
  const inherited = 'c'.repeat(64);
  const env = { [key]: inherited };
  const token = consumeCronShutdownToken(env, true);
  assert.equal(env[key], undefined);
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.notEqual(token, inherited);
  assert.notEqual(token, consumeCronShutdownToken({ [key]: inherited }, true));
});

test('missing or malformed development tokens are discarded', () => {
  for (const value of [undefined, '', 'short', 'x'.repeat(64), 'a'.repeat(65)]) {
    const env = { [key]: value };
    assert.match(consumeCronShutdownToken(env, false), /^[a-f0-9]{64}$/);
    assert.equal(env[key], undefined);
  }
});
