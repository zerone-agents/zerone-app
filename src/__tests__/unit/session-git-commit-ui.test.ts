import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('commit rows expand files and open revision diffs', () => {
  const panel = readFileSync('src/components/chat/SessionGitPanel.tsx', 'utf8');
  const preview = readFileSync('src/components/layout/panels/PreviewPanel.tsx', 'utf8');
  const context = readFileSync('src/hooks/usePanel.ts', 'utf8');

  assert.match(panel, /expandedCommit/);
  assert.match(panel, /\/api\/git\/commit-files\?/);
  assert.match(panel, /onOpenFile\(absPath, 'diff', commit\.hash\)/);
  assert.match(preview, /searchParams\.set\('commit', revision\)/);
  assert.match(preview, /\[filePath, baseDir, mode, revision, sessionId\]/);
  assert.match(context, /rightWorkspace:\s*RightWorkspaceController/);
});
