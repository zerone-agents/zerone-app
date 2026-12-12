import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('macOS electron-preview CI installs native deps before the real PTY smoke test', () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const electronPreview = workflow.match(/electron-preview:\n([\s\S]*?)\n  build:/);
  assert.ok(electronPreview, 'electron-preview job must exist');
  assert.match(
    electronPreview[1],
    /- run: npm ci\s*\n\s*- run: npm run test:terminal-native/,
  );
});
