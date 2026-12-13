import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const en = readFileSync('src/i18n/en.ts', 'utf8');
const zh = readFileSync('src/i18n/zh.ts', 'utf8');

const requiredKeys = [
  'workspace.title',
  'workspace.newTab',
  'workspace.files',
  'workspace.browser',
  'workspace.browserNumbered',
  'workspace.terminal',
  'workspace.terminalNumbered',
  'workspace.diffTitle',
  'workspace.launcherHint',
  'workspace.browserEmptyTitle',
  'workspace.browserEmptyDescription',
  'workspace.closeTab',
  'workspace.fullscreen',
  'workspace.restore',
  'workspace.collapse',
  'workspace.fileUnavailable',
  'workspace.terminalUnavailable',
];

test('workspace copy exists in English and Chinese', () => {
  for (const key of requiredKeys) {
    const expression = new RegExp(`'${key.replace('.', '\\.')}'\\s*:`);
    assert.match(en, expression, `English is missing ${key}`);
    assert.match(zh, expression, `Chinese is missing ${key}`);
  }
});

test('workspace Tab bar supports keyboard navigation and accessible names', () => {
  const source = readFileSync('src/components/workspace/WorkspaceTabBar.tsx', 'utf8');
  for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) {
    assert.match(source, new RegExp(key));
  }
  assert.match(source, /aria-label/);
  assert.match(source, /aria-selected/);
  assert.match(source, /aria-controls/);
});

test('workspace keeps inactive panels hidden, aria-hidden, and inert', () => {
  const source = readFileSync('src/components/workspace/RightWorkspacePanel.tsx', 'utf8');
  assert.match(source, /hidden=\{!active\}/);
  assert.match(source, /aria-hidden=\{!active\}/);
  assert.match(source, /inert=\{!active\}/);
});

test('workspace launcher exposes visible descriptions to assistive technology', () => {
  const source = readFileSync('src/components/workspace/WorkspaceLauncher.tsx', 'utf8');
  assert.match(source, /aria-describedby/);
  assert.match(source, /id=\{`workspace-launcher-\$\{option\.kind\}-description`\}/);
});

test('workspace plus menu returns focus to its trigger on Escape', () => {
  const source = readFileSync('src/components/workspace/WorkspaceTabBar.tsx', 'utf8');
  assert.match(source, /plusButtonRef/);
  assert.match(source, /plusButtonRef\.current\?\.focus\(\)/);
});

test('browser empty state associates its visible description with a unique id', () => {
  const source = readFileSync('src/components/workspace/BrowserWorkspaceTab.tsx', 'utf8');
  assert.match(source, /useId\(\)/);
  assert.match(source, /aria-describedby=\{descriptionId\}/);
  assert.match(source, /id=\{descriptionId\}/);
});
