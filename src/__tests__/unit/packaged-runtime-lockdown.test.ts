import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const mainSource = readFileSync(join(process.cwd(), 'electron/main.ts'), 'utf8');

test('limits reload and DevTools controls to development builds', () => {
  assert.match(mainSource, /devTools:\s*isDev/);
  assert.match(mainSource, /webContents\.on\('before-input-event'/);
  assert.match(mainSource, /const developmentViewMenuItems[\s\S]*?isDev \?/);
});
