import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useFileSearch } from '../../hooks/useFileSearch';
import { EditorState } from '@codemirror/state';

describe('preview file search', () => {
  it('returns CodeMirror offsets for CRLF matches including the last line', async () => {
    const content = 'first match\r\nsecond match\rthird match\nmatch';
    const editor = EditorState.create({ doc: content });
    let search!: ReturnType<typeof useFileSearch>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileSearch(content);
      useEffect(() => { search = current; });
      return null;
    }
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { search.setQuery('match'); });
    assert.equal(search.ranges.length, 4);
    for (const { from, to } of search.ranges) {
      assert.ok(to <= editor.doc.length);
      assert.equal(editor.sliceDoc(from, to), 'match');
    }
    await act(async () => { root.unmount(); });
  });
  it('finds text case-insensitively and cycles through matches', async () => {
    let search!: ReturnType<typeof useFileSearch>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileSearch('First 中文 first 中文');
      useEffect(() => { search = current; });
      return null;
    }
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { search.setOpen(true); search.setQuery('first'); });
    assert.equal(search.ranges.length, 2);
    assert.equal(search.index, 0);
    await act(async () => { search.move(1); });
    assert.equal(search.index, 1);
    await act(async () => { search.move(1); });
    assert.equal(search.index, 0);
    await act(async () => { search.setQuery('中文'); });
    assert.equal(search.ranges.length, 2);
    await act(async () => { search.close(); });
    assert.equal(search.open, false);
    assert.equal(search.query, '');
    await act(async () => { root.unmount(); });
  });
});
