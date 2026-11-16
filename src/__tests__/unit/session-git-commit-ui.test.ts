import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('commit rows expand files and open revision diffs', () => {
  const panel = readFileSync('src/components/chat/SessionGitPanel.tsx', 'utf8');
  const preview = readFileSync('src/components/layout/panels/PreviewPanel.tsx', 'utf8');
  const context = readFileSync('src/hooks/usePanel.ts', 'utf8');

  assert.match(panel, /expandedCommit/);
  assert.match(panel, /\/api\/git\/commit-files\?/);
  assert.match(panel, /setPreviewFile\(absPath, 'diff', commit\.hash\)/);
  assert.match(preview, /searchParams\.set\('commit', previewRevision\)/);
  assert.match(preview, /\[filePath, baseDir, previewMode, previewRevision, sessionId\]/);
  assert.match(context, /previewRevision:\s*string \| null/);
});
