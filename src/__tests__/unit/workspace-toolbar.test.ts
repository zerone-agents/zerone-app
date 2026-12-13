import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const toolbar = readFileSync('src/components/chat/ChatToolbar.tsx', 'utf8');
const shell = readFileSync('src/components/layout/AppShell.tsx', 'utf8');
const context = readFileSync('src/hooks/usePanel.ts', 'utf8');

test('workspace toolbar toggles the new controller', () => {
  assert.match(toolbar, /rightWorkspace\.toggleWorkspace\(\)/);
  assert.doesNotMatch(toolbar, /fileTreeOpen|setFileTreeOpen/);
});

test('workspace toolbar shortcut depends on stable controller callbacks', () => {
  assert.match(shell, /toggleWorkspace\(\)/);
  assert.doesNotMatch(shell, /setFileTreeOpen\(!fileTreeOpen\)/);
  assert.match(shell, /\}, \[[^\]]*confirmPreviewNavigation[^\]]*toggleWorkspace[^\]]*\]\);/);
  assert.doesNotMatch(shell, /\}, \[[^\]]*rightWorkspace[^\]]*\]\);/);
});

test('workspace toolbar no longer uses hover overlays or global preview state', () => {
  assert.doesNotMatch(toolbar, /fileTreeOverlayVisible|fileTreeOverlayLocked/);
  assert.doesNotMatch(toolbar, /setPreviewFile|setPreviewOpen|previewOpen|previewFile/);
  assert.doesNotMatch(toolbar, /onMouseEnter/);
  assert.match(toolbar, /normalizeWorkspacePath/);
  assert.match(toolbar, /rightWorkspace\.createTab\('file'/);
});

test('workspace toolbar places search and memory beside the title while open and hides duplicate window controls', () => {
  assert.match(toolbar, /const workspaceOpen = rightWorkspace\.state\.open/);
  assert.match(toolbar, /workspaceOpen\s*\?/);
  assert.match(toolbar, /!workspaceOpen\s*&&\s*<WindowControls\s*\/>/);
});

test('workspace toolbar panel context removes legacy preview and file-tree state', () => {
  assert.match(context, /rightWorkspace:\s*RightWorkspaceController/);
  assert.doesNotMatch(context, /fileTreeOpen|setFileTreeOpen|previewOpen|setPreviewOpen|previewFile|previewMode|previewRevision|setPreviewFile|setPreviewDiscardGuard|maxPreviewWidth|setMaxPreviewWidth|fileTreeOverlayVisible|setFileTreeOverlayVisible|fileTreeOverlayLocked|setFileTreeOverlayLocked/);
  assert.match(context, /confirmPreviewNavigation:\s*\(\)\s*=>\s*boolean/);
});
