import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('macOS electron-preview CI runs the real PTY smoke test', () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const electronPreview = workflow.match(/electron-preview:\n([\s\S]*?)\n  build:/);
  assert.ok(electronPreview, 'electron-preview job must exist');
  assert.match(electronPreview[1], /npm run test:terminal-native/);
});