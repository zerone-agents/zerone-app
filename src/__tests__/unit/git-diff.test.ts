import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildUntrackedDiff } from '../../lib/git-diff';

describe('git-diff', () => {
  it('builds untracked diff with all additions', () => {
    const diff = buildUntrackedDiff('src/foo.ts', 'export function foo() {\n  return 1;\n}\n');
    assert.ok(diff.startsWith('--- /dev/null\n+++ b/src/foo.ts'));
    assert.ok(diff.includes('@@ -0,0 +1,3 @@'));
    assert.ok(diff.includes('+export function foo() {'));
    assert.ok(diff.includes('+  return 1;'));
    assert.ok(diff.includes('+}'));
    assert.ok(!diff.includes('No newline'));
  });

  it('adds no-newline marker for untracked file without trailing newline', () => {
    const diff = buildUntrackedDiff('src/foo.ts', 'a');
    assert.ok(diff.includes('\\ No newline at end of file'));
  });
});
