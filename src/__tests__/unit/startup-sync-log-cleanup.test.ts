import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const main = readFileSync('electron/main.ts', 'utf8');
const auth = readFileSync('electron/auth.ts', 'utf8');
const authStartup = readFileSync('electron/auth-startup.ts', 'utf8');
const syncEngine = readFileSync('src/lib/sync/sync-engine.ts', 'utf8');
const syncScheduler = readFileSync('src/lib/sync/sync-scheduler.ts', 'utf8');

test('moves routine startup and sync diagnostics out of the terminal', () => {
  assert.doesNotMatch(main, /\[gpu\]/);
  assert.doesNotMatch(main, /Loaded \$\{Object\.keys\(env\)\.length\} env vars/);
  assert.doesNotMatch(main, /Checking authentication/);
  assert.doesNotMatch(main, /Authentication restored, user/);
  assert.doesNotMatch(main, /Dev mode: connecting/);
  assert.doesNotMatch(main, /createWindow returned/);
  assert.match(main, /systemDiagnosticLog\.info\(`gpu\.\$\{event\}`/);
  assert.match(main, /systemDiagnosticLog\.info\('app-activity-keepalive-started'\)/);

  assert.doesNotMatch(auth, /Network check OK/);
  assert.doesNotMatch(authStartup, /Token validated, user/);
  assert.doesNotMatch(authStartup, /Token refreshed, user/);

  assert.doesNotMatch(syncEngine, /\[Message-Sync-Result\]/);
  assert.doesNotMatch(syncEngine, /\[sync\] Completed/);
  assert.match(syncEngine, /diagnosticLog\.info\('sync-completed'/);
  assert.doesNotMatch(syncScheduler, /\[sync-scheduler\] Started/);
  assert.doesNotMatch(syncScheduler, /\[sync-scheduler\] Stopped/);
  assert.match(syncScheduler, /diagnosticLog\.info\('sync-scheduler-started'\)/);
});
