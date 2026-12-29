import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const file = readFileSync('src/components/workspace/FileWorkspaceTab.tsx', 'utf8');
const diffs = readFileSync('src/components/workspace/DiffsWorkspaceTab.tsx', 'utf8');
const layout = readFileSync('src/components/workspace/WorkspacePreviewLayout.tsx', 'utf8');

test('file Tab passes its own identity and preview state to PreviewPanel', () => {
  assert.match(file, /<WorkspacePreviewLayout/);
  assert.match(diffs, /<WorkspacePreviewLayout/);
  assert.match(layout, /tabId=\{tab\.id\}/);
  assert.match(file, /selection=\{tab\.state\}/);
  assert.match(file, /instanceId=\{tab\.id\}/);
});

test('file tree selection calls selectFile for the current Tab only', () => {
  assert.match(file, /controller\.selectFile\(tab\.id/);
  assert.doesNotMatch(file, /setPreviewFile/);
});

test('file Tab keeps the tree inline and compresses the preview', () => {
  assert.match(layout, /data-workspace-preview=\{tab\.id\}\s+className=\{`flex min-w-0 flex-1/);
  assert.match(layout, /data-tree-overlay=\{false\}/);
  assert.match(layout, /setTreeVisible\(tab\.id, !treeVisible\)/);
  assert.doesNotMatch(layout, /absolute inset-y-0|shadow-lg|setTreeVisible\(tab\.id, false\)/);
});

test('file Tab and workspace shell do not mount the removed sidebar Todo panel', () => {
  const shell = readFileSync('src/components/workspace/RightWorkspacePanel.tsx', 'utf8');
  assert.doesNotMatch(file, /WorkspaceSharedPanels|SessionTodoPanel/);
  assert.doesNotMatch(shell, /WorkspaceSharedPanels|SessionTodoPanel/);
});

test('file Tab spans the preview header across the inline tree', () => {
  assert.match(layout, /const spanHeader = Boolean\(selection\.currentPath\) && !isMemory/);
  assert.match(layout, /headerSpansWorkspace=\{spanHeader\}/);
  assert.match(layout, /externalResizing=\{resizing \|\| treeResizing\}/);
});

test('memory Tab hides the file tree and shared panels', () => {
  assert.match(layout, /const isMemory = !isDiffs && isWorkspaceMemoryPath\(selection\.currentPath\)/);
  assert.match(layout, /const treeEnabled = !isMemory/);
  assert.match(layout, /\{treeEnabled \? \(/);
});

test('file tree stays mounted while width and opacity animate', () => {
  assert.match(layout, /transition-\[width,opacity\] duration-200/);
  assert.match(layout, /const preferredWidth = treeVisible \? controller\.state\.fileTreeWidth : 0/);
  assert.match(layout, /width: preferredWidth,/);
  assert.match(layout, /maxWidth: treeCap,/);
  assert.match(layout, /opacity: treeVisible \? 1 : 0/);
  assert.match(layout, /aria-hidden=\{!treeVisible\}/);
  assert.match(layout, /inert=\{!treeVisible\}/);
});

test('file Tab shows an empty state before a file is selected', () => {
  assert.match(layout, /data-file-empty-state/);
  assert.match(layout, /workspace\.openFile/);
  assert.match(layout, /workspace\.selectFileHint/);
});

test('preview header hosts the project folder open control', () => {
  const fileTree = readFileSync('src/components/project/FileTree.tsx', 'utf8');
  assert.match(layout, /directoryLabel=\{!isDiffs && directory \? directoryLabel : undefined\}/);
  assert.match(layout, /onOpenDirectory=\{directory \? handleOpenDirectory : undefined\}/);
  assert.doesNotMatch(fileTree, /DirectoryGroupHeader/);
});

test('file Tab shell replaces the legacy panel and overlay state', () => {
  const shell = readFileSync('src/components/chat/ChatSessionShell.tsx', 'utf8');
  assert.match(shell, /<RightWorkspacePanel[\s\S]*?fullscreen=/);
  assert.doesNotMatch(shell, /ChatFilePanel|fileTreeOverlay|file-tree-resized|zerone:file-tree-width|zerone:preview-width/);
});
