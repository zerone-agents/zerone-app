import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const toolbar = readFileSync('src/components/chat/ChatToolbar.tsx', 'utf8');
const controls = readFileSync('src/components/workspace/WorkspaceHeaderControls.tsx', 'utf8');
const shell = readFileSync('src/components/layout/AppShell.tsx', 'utf8');
const context = readFileSync('src/hooks/usePanel.ts', 'utf8');

test('the session header owns a single workspace toggle', () => {
  const session = readFileSync('src/components/chat/ChatSessionShell.tsx', 'utf8');
  assert.match(session, /<WorkspaceHeaderControls/);
  assert.match(controls, /rightWorkspace\.toggleWorkspace\(\)/);
  assert.doesNotMatch(toolbar, /fileTreeOpen|setFileTreeOpen/);
});

test('workspace toolbar shortcut depends on stable controller callbacks', () => {
  assert.match(shell, /toggleWorkspace\(\)/);
  assert.doesNotMatch(shell, /setFileTreeOpen\(!fileTreeOpen\)/);
  assert.match(shell, /useWorkspaceRouter\(confirmNavigation\)/);
  assert.match(shell, /useWorkspaceNavigationGuard\(confirmNavigation\)/);
  assert.match(shell, /\}, \[[^\]]*router[^\]]*toggleWorkspace[^\]]*\]\);/);
  assert.doesNotMatch(shell, /\}, \[[^\]]*rightWorkspace[^\]]*\]\);/);
});

test('workspace toolbar no longer uses hover overlays or global preview state', () => {
  assert.doesNotMatch(toolbar, /fileTreeOverlayVisible|fileTreeOverlayLocked/);
  assert.doesNotMatch(toolbar, /setPreviewFile|setPreviewOpen|previewOpen|previewFile/);
  assert.doesNotMatch(toolbar, /onMouseEnter/);
  assert.match(toolbar, /openWorkspaceMemory/);
  assert.doesNotMatch(toolbar, /memoryControl|fileTree\.workspaceMemory/);
});

test('workspace toolbar keeps search in the right action group and hides duplicate window controls', () => {
  assert.equal((toolbar.match(/\{searchControl\}/g) ?? []).length, 1);
  assert.equal((toolbar.match(/\{memoryControl\}/g) ?? []).length, 0);
  assert.match(controls, /<WindowControls\s*\/>/);
  assert.doesNotMatch(toolbar, /SidebarSimple|WindowControls/);
  assert.doesNotMatch(readFileSync('src/components/workspace/WorkspaceTabBar.tsx', 'utf8'), /SidebarSimple/);
});

test('fullscreen and restore use directional arrows', () => {
  const tabBar = readFileSync('src/components/workspace/WorkspaceTabBar.tsx', 'utf8');
  assert.match(tabBar, /fullscreen \? <ArrowsInSimple/);
  assert.match(tabBar, /: <ArrowsOutSimple/);
});

test('memory entry is shared by the launcher and the new Tab menu', () => {
  const entries = readFileSync('src/components/workspace/workspace-tab-entries.ts', 'utf8');
  const launcher = readFileSync('src/components/workspace/WorkspaceLauncher.tsx', 'utf8');
  const tabBar = readFileSync('src/components/workspace/WorkspaceTabBar.tsx', 'utf8');
  assert.match(entries, /workspace\.memory/);
  assert.match(entries, /openWorkspaceMemory/);
  assert.match(launcher, /buildWorkspaceTabEntries/);
  assert.match(launcher, /cursor-pointer/);
  assert.match(tabBar, /buildWorkspaceTabEntries/);
  assert.match(tabBar, /DropdownMenuContent/);
  assert.match(tabBar, /onOpenChange=\{setMenuOpen\}/);
});

test('workspace toolbar panel context removes legacy preview and file-tree state', () => {
  assert.match(context, /rightWorkspace:\s*RightWorkspaceController/);
  assert.doesNotMatch(context, /fileTreeOpen|setFileTreeOpen|previewOpen|setPreviewOpen|previewFile|previewMode|previewRevision|setPreviewFile|setPreviewDiscardGuard|maxPreviewWidth|setMaxPreviewWidth|fileTreeOverlayVisible|setFileTreeOverlayVisible|fileTreeOverlayLocked|setFileTreeOverlayLocked/);
  assert.doesNotMatch(context, /confirmPreviewNavigation/);
});
