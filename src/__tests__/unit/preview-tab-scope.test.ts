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

test('search surface marker is released when a file Tab is no longer active', () => {
  assert.match(source, /useEffect\(\(\) => \{\n\s*if \(!active\) return;\n\s*document\.body\.dataset\.searchSurface = 'file';/);
  assert.match(source, /if \(document\.body\.dataset\.searchSurface === 'file'\) \{\n\s*delete document\.body\.dataset\.searchSurface;/);
  assert.match(source, /\}, \[active\]\);/);
});

test('external preview does not clear the current Tab', () => {
  assert.match(source, /onOpenExternal\(\)/);
  assert.doesNotMatch(source, /if \(!setPreviewFile\(null\)\) return;/);
});

test('conflict warnings render independently of the secure preview mode', () => {
  assert.match(source, /editMode && conflictKind !== null/);
  assert.doesNotMatch(source, /UNIFIED_PREVIEW && editMode && conflictVersion !== undefined/);
});
