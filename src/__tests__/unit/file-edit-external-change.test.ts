import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useFileEdit } from '../../hooks/useFileEdit';

describe('external changes in file preview mode', () => {
  const originalFetch = globalThis.fetch;
  after(() => { globalThis.fetch = originalFetch; });

  it('external change refreshes a clean file-preview editor', async () => {
    let reads = 0;
    globalThis.fetch = (async () => {
      reads++;
      return Response.json({ content: reads === 1 ? 'original' : 'external' });
    }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/file.txt' });
      useEffect(() => { editor = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { await editor.handleEnterEdit(); });
    await act(async () => { await editor.handleExternalChange(); });
    assert.equal(reads, 2);
    assert.equal(editor.editContent, 'external');
    assert.equal(editor.dirty, false);
    await act(async () => { root.unmount(); });
  });

  it('external change preserves a dirty file-preview draft', async () => {
    let reads = 0;
    globalThis.fetch = (async () => {
      reads++;
      return Response.json({ content: reads === 1 ? 'original' : 'external' });
    }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/file.txt' });
      useEffect(() => { editor = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { await editor.handleEnterEdit(); });
    await act(async () => { editor.handleContentChange('my draft'); });
    await act(async () => { await editor.handleExternalChange(); });
    assert.equal(reads, 2);
    assert.equal(editor.editContent, 'my draft');
    assert.equal(editor.dirty, true);
    assert.equal(editor.conflictVersion, null);
    await act(async () => { root.unmount(); });
  });
});
