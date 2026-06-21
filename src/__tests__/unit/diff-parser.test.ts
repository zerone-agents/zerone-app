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
    assert.equal(parsed.additions, 1);
    assert.equal(parsed.deletions, 1);
    assert.equal(parsed.hunks[0].lines.length, 4);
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

  it('aligns adds and removes', () => {
    const diff = `@@ -1,3 +1,3 @@
 a
-b
+c
`;
    const parsed = parseUnifiedDiff(diff);
    const rows = alignHunkRows(parsed.hunks[0]);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].type, 'context');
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
});
