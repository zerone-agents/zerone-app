import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const { on, jobs } = parse(workflow);

test('main build waits for the Linux checks but not the macOS Electron preview', () => {
  assert.deepEqual(new Set(jobs.build.needs), new Set(['check', 'unit', 'session-input-e2e']));
});

test('Electron preview runs automatically as an optional check on PRs and main pushes', () => {
  const preview = jobs['electron-preview'];
  assert.ok(on.pull_request.branches.includes('main'));
  assert.ok(on.push.branches.includes('main'));
  assert.equal(preview.if, undefined);
  assert.match(preview.name, /\(optional\)/i);
  assert.equal(preview['continue-on-error'], true);
});

test('macOS electron-preview CI installs native deps before the real PTY smoke test', () => {
  const electronPreview = workflow.match(/electron-preview:\n([\s\S]*?)\n  build:/);
  assert.ok(electronPreview, 'electron-preview job must exist');
  assert.match(
    electronPreview[1],
    /- run: npm ci\s*\n\s*- run: npm run test:terminal-native/,
  );
});
