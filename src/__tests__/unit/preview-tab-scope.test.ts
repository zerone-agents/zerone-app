import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('src/components/layout/panels/PreviewPanel.tsx', 'utf8');

test('PreviewPanel receives session and Tab identity instead of global preview state', () => {
  assert.match(source, /tabId: string/);
  assert.match(source, /sessionId: string/);
  assert.match(source, /registerDiscardGuard/);
  assert.doesNotMatch(source, /previewFile, previewMode, previewRevision, setPreviewFile/);
});

test('PreviewPanel keeps per-Tab operation identity and active search gating', () => {
  assert.match(source, /JSON\.stringify\(\[tabId, sessionId, filePath, baseDir, mode, revision\]\)/);
  assert.match(source, /useFileSearchShortcut\(canSearchFile && active/);
});

test('external preview does not clear the current Tab', () => {
  assert.match(source, /onOpenExternal\(\)/);
  assert.doesNotMatch(source, /if \(!setPreviewFile\(null\)\) return;/);
});
