import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync('electron/main.ts', 'utf8');

test('records the session that starts and stops the stream power blocker', () => {
  assert.match(source, /systemDiagnosticLog\.info\('stream-power-blocker-started', \{ sessionId \}\)/);
  assert.match(source, /systemDiagnosticLog\.info\('stream-power-blocker-stopped', \{ sessionId \}\)/);
  assert.match(source, /prevent-app-suspension stopped for', sessionId/);
});
