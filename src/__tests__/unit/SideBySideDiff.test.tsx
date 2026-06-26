import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderToString } from 'react-dom/server';
import { SideBySideDiff } from '../../components/chat/SideBySideDiff';
import { parseUnifiedDiff } from '../../lib/diff-parser';

describe('SideBySideDiff inline rendering', () => {
  it('renders context lines once without +/- markers', () => {
    const diff = `@@ -10,5 +10,5 @@
 export function foo() {
-  return 1;
+  return 2;
 }
`;
    const parsed = parseUnifiedDiff(diff);
    const html = renderToString(<SideBySideDiff hunks={parsed.hunks} inline />);

    const functionDeclaration = html.match(/>export function foo\(\) \{/g) ?? [];
    assert.equal(functionDeclaration.length, 1, 'context line should render only once');

    const closingBrace = html.match(/>\}\u003c/g) ?? [];
    assert.equal(closingBrace.length, 1, 'closing brace should render only once');

    const minusCount = html.match(/>-\u003c/g)?.length ?? 0;
    const plusCount = html.match(/>\+\u003c/g)?.length ?? 0;
    assert.equal(minusCount, 1, 'should render one remove marker');
    assert.equal(plusCount, 1, 'should render one add marker');
  });

  it('renders unchanged multi-line context only once', () => {
    const diff = `@@ -1,5 +1,5 @@
 a
 b
-c
+d
 e
`;
    const parsed = parseUnifiedDiff(diff);
    const html = renderToString(<SideBySideDiff hunks={parsed.hunks} inline />);

    assert.equal((html.match(/>a\u003c/g) ?? []).length, 1);
    assert.equal((html.match(/>b\u003c/g) ?? []).length, 1);
    assert.equal((html.match(/>e\u003c/g) ?? []).length, 1);
    assert.equal((html.match(/>-\u003c/g) ?? []).length, 1);
    assert.equal((html.match(/>\+\u003c/g) ?? []).length, 1);
  });

  it('renders neutral marker for context lines', () => {
    const diff = `@@ -1,3 +1,3 @@
 a
-b
+c
 d
`;
    const parsed = parseUnifiedDiff(diff);
    const html = renderToString(<SideBySideDiff hunks={parsed.hunks} inline />);

    const contextA = html.match(/>a\u003c/g) ?? [];
    const contextD = html.match(/>d\u003c/g) ?? [];
    assert.equal(contextA.length, 1);
    assert.equal(contextD.length, 1);
    assert.equal((html.match(/>-\u003c/g) ?? []).length, 1);
    assert.equal((html.match(/>\+\u003c/g) ?? []).length, 1);
  });
});
