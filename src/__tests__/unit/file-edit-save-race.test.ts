import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useFileEdit } from '../../hooks/useFileEdit';

describe('editor saves while typing', () => {
  const originalFetch = globalThis.fetch;
  after(() => { globalThis.fetch = originalFetch; });

  it('keeps later edits dirty and saves the content captured at request time', async () => {
    let finishSave!: (response: Response) => void;
    let requestBody = '';
    globalThis.fetch = (async (input, init) => {
      if (String(input).startsWith('/api/files/content')) return new Response(JSON.stringify({ content: 'original' }));
      requestBody = String(init?.body);
      return new Promise<Response>(resolve => { finishSave = resolve; });
    }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/example.txt' });
      useEffect(() => { editor = current; });
      return null;
    }
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { await editor.handleEnterEdit(); });
    await act(async () => { editor.handleContentChange('first draft'); });
    let saving!: Promise<void>;
    await act(async () => { saving = editor.handleSave(); });
    await act(async () => { editor.handleContentChange('later draft'); });
    await act(async () => { finishSave(new Response(JSON.stringify({ success: true }))); await saving; });
    assert.equal(JSON.parse(requestBody).content, 'first draft');
    assert.equal(editor.editContent, 'later draft');
    assert.equal(editor.dirty, true);
    await act(async () => { editor.handleContentChange('first draft'); });
    assert.equal(editor.dirty, false);
    await act(async () => { root.unmount(); });
  });
  it('does not apply an old file save result to the next file', async () => {
    let finishSave!: (response: Response) => void;
    globalThis.fetch = (async (input) => {
      if (String(input).startsWith('/api/files/content')) return new Response(JSON.stringify({ content: 'original' }));
      return new Promise<Response>(resolve => { finishSave = resolve; });
    }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness({ filePath }: { filePath: string }) {
      const current = useFileEdit({ filePath });
      useEffect(() => { editor = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness, { filePath: '/tmp/first.txt' })); });
    await act(async () => { await editor.handleEnterEdit(); });
    await act(async () => { editor.handleContentChange('first draft'); });
    let saving!: Promise<void>;
    await act(async () => { saving = editor.handleSave(); });
    await act(async () => {
      editor.resetEditState();
      root.update(createElement(Harness, { filePath: '/tmp/second.txt' }));
    });
    await act(async () => { await editor.handleEnterEdit(); });
    await act(async () => { editor.handleContentChange('second draft'); });
    await act(async () => { finishSave(new Response(JSON.stringify({ success: true }))); await saving; });
    assert.equal(editor.editContent, 'second draft');
    assert.equal(editor.dirty, true);
    await act(async () => { root.unmount(); });
  });
});
