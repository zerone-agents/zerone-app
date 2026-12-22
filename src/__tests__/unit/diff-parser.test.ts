import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseUnifiedDiff, alignHunkRows } from '../../lib/diff-parser';

describe('diff-parser', () => {
  it('parses a single hunk', () => {
    const diff = `--- a/src/lib/foo.ts
+++ b/src/lib/foo.ts
@@ -10,5 +10,5 @@
 export function foo() {
-  return 1;
+  return 2;
 }
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.hunks.length, 1);
    assert.equal(parsed.hunks[0].oldStart, 10);
    assert.equal(parsed.hunks[0].oldCount, 5);
    assert.equal(parsed.hunks[0].newStart, 10);
    assert.equal(parsed.hunks[0].newCount, 5);
    assert.equal(parsed.additions, 1);
    assert.equal(parsed.deletions, 1);
    assert.equal(parsed.hunks[0].lines.length, 4);
    assert.deepEqual(parsed.hunks[0].lines.map(l => ({ type: l.type, oldLine: l.oldLine, newLine: l.newLine })), [
      { type: 'context', oldLine: 10, newLine: 10 },
      { type: 'remove', oldLine: 11, newLine: undefined },
      { type: 'add', oldLine: undefined, newLine: 11 },
      { type: 'context', oldLine: 12, newLine: 12 },
    ]);
  });

  it('parses multiple hunks', () => {
    const diff = `--- a/file
+++ b/file
@@ -1,3 +1,3 @@
 a
-b
+c
 d
@@ -10,3 +10,3 @@
 x
-y
+z
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.hunks.length, 2);
  });

  it('keeps staged and unstaged headers outside the preceding hunk', () => {
    const patch = `diff --git a/file b/file
--- a/file
+++ b/file
@@ -3 +3 @@
--- removed
+++ added
`;
    const parsed = parseUnifiedDiff(patch + '\n' + patch);
    assert.equal(parsed.additions, 2);
    assert.equal(parsed.deletions, 2);
    assert.deepEqual(parsed.hunks.map(h => h.lines.map(line => line.content)), [
      ['-- removed', '++ added'], ['-- removed', '++ added'],
    ]);
  });

  it('aligns adds and removes', () => {
    const diff = `@@ -1,3 +1,3 @@
 a
-b
+c
`;
    const parsed = parseUnifiedDiff(diff);
    const rows = alignHunkRows(parsed.hunks[0]);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].type, 'change');
    assert.equal(rows[1].oldContent, 'b');
    assert.equal(rows[1].newContent, 'c');
  });

  it('pads unbalanced add/remove groups', () => {
    const diff = `@@ -1,4 +1,2 @@
 a
-b
-c
+d
`;
    const parsed = parseUnifiedDiff(diff);
    const rows = alignHunkRows(parsed.hunks[0]);
    assert.equal(rows.length, 3);
    assert.equal(rows[1].oldContent, 'b');
    assert.equal(rows[1].newContent, 'd');
    assert.equal(rows[2].oldContent, 'c');
    assert.equal(rows[2].newContent, undefined);
  });

  it('returns empty result for empty diff', () => {
    const parsed = parseUnifiedDiff('');
    assert.equal(parsed.hunks.length, 0);
    assert.equal(parsed.additions, 0);
    assert.equal(parsed.deletions, 0);
  });

  it('skips "\\ No newline at end of file" markers', () => {
    const diff = `@@ -1,3 +1,3 @@
 a
-b
+c
\\ No newline at end of file
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.hunks[0].lines.length, 3);
    assert.equal(parsed.additions, 1);
    assert.equal(parsed.deletions, 1);
  });

  it('ignores malformed hunk headers', () => {
    const diff = `@@ not a header @@
 a
-b
+c
`;
    const parsed = parseUnifiedDiff(diff);
    assert.equal(parsed.hunks.length, 0);
    assert.equal(parsed.additions, 0);
    assert.equal(parsed.deletions, 0);
  });

  it('aligns interleaved add/remove groups', () => {
    const diff = `@@ -1,4 +1,4 @@
 a
+b
-c
+d
-e
 f
`;
    const parsed = parseUnifiedDiff(diff);
    const rows = alignHunkRows(parsed.hunks[0]);
    assert.equal(rows.length, 4);
    assert.equal(rows[0].type, 'context');
    assert.equal(rows[0].oldLine, 1);
    assert.equal(rows[0].newLine, 1);
    assert.equal(rows[1].type, 'change');
    assert.equal(rows[1].oldContent, 'c');
    assert.equal(rows[1].newContent, 'b');
    assert.equal(rows[1].oldLine, 2);
    assert.equal(rows[1].newLine, 2);
    assert.equal(rows[2].type, 'change');
    assert.equal(rows[2].oldContent, 'e');
    assert.equal(rows[2].newContent, 'd');
    assert.equal(rows[2].oldLine, 3);
    assert.equal(rows[2].newLine, 3);
    assert.equal(rows[3].type, 'context');
    assert.equal(rows[3].oldContent, 'f');
    assert.equal(rows[3].newContent, 'f');
    assert.equal(rows[3].oldLine, 4);
    assert.equal(rows[3].newLine, 4);
  });
});
