import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildUntrackedDiff, parseGitNumstat } from '../../lib/git-diff';
import { GitRenamePatchError, readFilePatch } from '../../lib/git-diff-context';

describe('git-diff', () => {
  it('identifies missing and malformed rename patches for the diff API', async () => {
    for (const raw of ['', 'record\0\0diff --git a/old b/new\n', 'record\0old\0new\0\0diff --git a/old b/new\n']) {
      await assert.rejects(readFilePatch(async () => raw, 'new', 'old'), GitRenamePatchError);
    }
  });

  for (const body of ['', 'invalid']) {
    it(`rejects a valid rename record with ${body || 'empty'} patch content`, async () => {
      const record = `:100644 100644 ${'a'.repeat(40)} ${'b'.repeat(40)} R090`;
      const raw = [record, 'old', 'new', '', body].join('\0');
      await assert.rejects(readFilePatch(async () => raw, 'new', 'old'), {
        constructor: GitRenamePatchError,
        message: 'Invalid rename patch',
      });
    });
  }

  it('rejects stale rename pairs instead of forwarding another file’s patch', async () => {
    const record = `:100644 100644 ${'a'.repeat(40)} ${'b'.repeat(40)} R090`;
    const patch = [record, 'a', 'a/other', '', 'diff --git a/a b/a/other\n+other\n'].join('\0');
    await assert.rejects(readFilePatch(async () => patch, 'a/new', 'a'), { constructor: GitRenamePatchError, message: 'Rename paths changed' });
    await assert.rejects(readFilePatch(async () => patch, 'a/other', 'b'), { constructor: GitRenamePatchError, message: 'Rename paths changed' });
  });

  it('merges NUL-delimited rename counts without treating path characters as separators', () => {
    const target = 'new\tname\nwith => text';
    const staged = ['-\t-\t', 'binary', 'moved.bin', '2\t1\t', 'old.txt', target, '0\t0\t', 'a', 'b', ''].join('\0');
    const unstaged = `3\t4\t${target}\0`;
    assert.deepEqual([...parseGitNumstat(staged, unstaged)], [
      [target, { additions: 5, deletions: 5 }],
      ['b', { additions: 0, deletions: 0 }],
    ]);
  });

  it('builds untracked diff with trailing newline', () => {
    const diff = buildUntrackedDiff('src/foo.ts', 'export function foo() {\n  return 1;\n}\n');
    assert.equal(
      diff,
      '--- /dev/null\n+++ b/src/foo.ts\n@@ -0,0 +1,3 @@\n+export function foo() {\n+  return 1;\n+}\n'
    );
  });

  it('adds no-newline marker for content without trailing newline', () => {
    const diff = buildUntrackedDiff('src/foo.ts', 'a');
    assert.equal(
      diff,
      '--- /dev/null\n+++ b/src/foo.ts\n@@ -0,0 +1,1 @@\n+a\n\\ No newline at end of file\n'
    );
  });

  it('normalizes CRLF to LF', () => {
    const diff = buildUntrackedDiff('src/foo.ts', 'line1\r\nline2\r\n');
    assert.equal(
      diff,
      '--- /dev/null\n+++ b/src/foo.ts\n@@ -0,0 +1,2 @@\n+line1\n+line2\n'
    );
    assert.ok(!diff.includes('\r'));
  });

  it('returns header only for empty content', () => {
    const diff = buildUntrackedDiff('src/empty.ts', '');
    assert.equal(diff, '--- /dev/null\n+++ b/src/empty.ts\n');
  });

  it('handles internal blank lines', () => {
    const diff = buildUntrackedDiff('src/bar.ts', 'a\n\nb\n');
    assert.equal(
      diff,
      '--- /dev/null\n+++ b/src/bar.ts\n@@ -0,0 +1,3 @@\n+a\n+\n+b\n'
    );
  });

  it('escapes paths with spaces and tabs', () => {
    const diff = buildUntrackedDiff('path with space\tand tab.txt', 'x\n');
    assert.ok(diff.includes('+++ b/"path with space\\tand tab.txt"\n'));
  });
});
