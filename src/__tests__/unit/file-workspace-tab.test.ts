import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('src/components/workspace/FileWorkspaceTab.tsx', 'utf8');

test('file Tab passes its own identity and preview state to PreviewPanel', () => {
  assert.match(source, /tabId=\{tab\.id\}/);
  assert.match(source, /filePath=\{tab\.state\.currentPath\}/);
  assert.match(source, /mode=\{tab\.state\.mode\}/);
  assert.match(source, /revision=\{tab\.state\.revision\}/);
  assert.match(source, /instanceId=\{tab\.id\}/);
});

test('file tree selection calls selectFile for the current Tab only', () => {
  assert.match(source, /controller\.selectFile\(tab\.id/);
  assert.doesNotMatch(source, /setPreviewFile/);
});

test('file Tab uses a narrow internal tree overlay and shared layout widths', () => {
  assert.match(source, /maxWidth < 560/);
  assert.match(source, /controller\.state\.fileTreeWidth/);
  assert.match(source, /controller\.state\.previewWidth/);
  assert.match(source, /controller\.setTreeVisible\(tab\.id, false\)/);
});

test('file Tab shared panels stay mounted and receive the active file state only', () => {
  const shared = readFileSync('src/components/workspace/WorkspaceSharedPanels.tsx', 'utf8');
  assert.match(shared, /activeFile = active\?\.kind === 'file' \? active : null/);
  assert.match(shared, /hidden=\{!visible\}/);
  assert.match(shared, /aria-hidden=\{!visible\}/);
  assert.match(shared, /inert=\{!visible\}/);
  assert.match(shared, /currentPath=\{activeFile\?\.state\.currentPath \?\? null\}/);
  assert.match(shared, /mode=\{activeFile\?\.state\.mode \?\? 'file'\}/);
  assert.match(shared, /revision=\{activeFile\?\.state\.revision \?\? null\}/);
  assert.match(shared, /controller\.selectFile\(activeFile\.id/);
  assert.match(shared, /<SessionTodoPanel \/>/);
  assert.doesNotMatch(shared, /return null/);
});

test('file Tab shell replaces the legacy panel and overlay state', () => {
  const shell = readFileSync('src/components/chat/ChatSessionShell.tsx', 'utf8');
  assert.match(shell, /<RightWorkspacePanel \/>/);
  assert.doesNotMatch(shell, /ChatFilePanel|fileTreeOverlay|file-tree-resized|zerone:file-tree-width|zerone:preview-width/);
});
