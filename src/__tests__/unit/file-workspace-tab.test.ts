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

test('file Tab keeps the tree inline and compresses the preview', () => {
  assert.match(source, /const previewWidth = Math\.max\(0, maxWidth - \(treeOpen \? controller\.state\.fileTreeWidth : 0\)\)/);
  assert.match(source, /data-tree-overlay=\{false\}/);
  assert.match(source, /setTreeVisible\(tab\.id, !treeVisible\)/);
  assert.doesNotMatch(source, /absolute inset-y-0|shadow-lg|setTreeVisible\(tab\.id, false\)/);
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

test('file Tab spans the preview header across the inline tree', () => {
  assert.match(source, /const spanHeader = Boolean\(tab\.state\.currentPath\) && !isMemory/);
  assert.match(source, /headerSpansWorkspace=\{spanHeader\}/);
  assert.match(source, /externalResizing=\{resizing \|\| treeResizing\}/);
});

test('memory Tab hides the file tree and shared panels', () => {
  assert.match(source, /const isMemory = isWorkspaceMemoryPath\(tab\.state\.currentPath\)/);
  assert.match(source, /const treeEnabled = !isMemory/);
  assert.match(source, /\{treeEnabled \? \(/);
});

test('file tree stays mounted while width and opacity animate', () => {
  assert.match(source, /transition-\[width,opacity\] duration-200/);
  assert.match(source, /width: treeVisible \? Math\.min/);
  assert.match(source, /aria-hidden=\{!treeVisible\}/);
  assert.match(source, /inert=\{!treeVisible\}/);
});

test('file Tab shows an empty state before a file is selected', () => {
  assert.match(source, /data-file-empty-state/);
  assert.match(source, /workspace\.openFile/);
  assert.match(source, /workspace\.selectFileHint/);
});

test('preview header hosts the project folder open control', () => {
  const fileTree = readFileSync('src/components/project/FileTree.tsx', 'utf8');
  assert.match(source, /directoryLabel=\{directory \? directoryLabel : undefined\}/);
  assert.match(source, /onOpenDirectory=\{directory \? handleOpenDirectory : undefined\}/);
  assert.doesNotMatch(fileTree, /DirectoryGroupHeader/);
});

test('file Tab shell replaces the legacy panel and overlay state', () => {
  const shell = readFileSync('src/components/chat/ChatSessionShell.tsx', 'utf8');
  assert.match(shell, /<RightWorkspacePanel[\s\S]*?fullscreen=/);
  assert.doesNotMatch(shell, /ChatFilePanel|fileTreeOverlay|file-tree-resized|zerone:file-tree-width|zerone:preview-width/);
});
