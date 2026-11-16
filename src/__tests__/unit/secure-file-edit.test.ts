import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useFileEdit } from '../../hooks/useFileEdit';

describe('secure file editing', () => {
  const originalFetch = globalThis.fetch;
  after(() => { globalThis.fetch = originalFetch; });
  it('sends a large draft as scoped binary data and retains it if saving fails', async () => {
    const initialVersion = 'a'.repeat(64);
    let requestUrl = '';
    let requestInit: RequestInit | undefined;
    globalThis.fetch = (async (input, init) => {
      if (!init?.method) return new Response('original', { headers: { 'x-file-version': initialVersion } });
      requestUrl = String(input);
      requestInit = init;
      return new Response(null, { status: 507 });
    }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/big file.txt', secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    try {
      await act(async () => { root = create(createElement(Harness)); });
      await act(async () => { await editor.handleEnterEdit(); });
      const draft = `${'x'.repeat(8 * 1024 * 1024)}😀`;
      await act(async () => { editor.handleContentChange(draft); });
      await act(async () => { await assert.rejects(editor.handleSave()); });
      const url = new URL(requestUrl, 'http://localhost');
      assert.equal(url.pathname, '/api/files/secure-preview-save');
      assert.equal(url.searchParams.get('stream'), '1');
      assert.equal(url.searchParams.get('session'), 'session');
      assert.equal(url.searchParams.get('path'), '/tmp/big file.txt');
      assert.equal(url.searchParams.get('version'), initialVersion);
      assert.equal((requestInit?.headers as Record<string, string>)['Content-Type'], 'application/octet-stream');
      assert.ok(requestInit?.body instanceof Uint8Array);
      assert.equal(new TextDecoder().decode(requestInit.body), draft);
      assert.equal(editor.editContent, draft);
      assert.equal(editor.dirty, true);
    } finally { if (root) await act(async () => { root.unmount(); }); }
  });
  it('aborts a completed old-file load instead of switching the new file into edit mode', async () => {
    let finish!: (response: Response) => void;
    globalThis.fetch = (async () => new Promise<Response>(resolve => { finish = resolve; })) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness({ filePath }: { filePath: string }) {
      const current = useFileEdit({ filePath, secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness, { filePath: '/tmp/first.txt' })); });
    let pending!: Promise<void>;
    await act(async () => { pending = editor.handleEnterEdit(); });
    await act(async () => { editor.resetEditState(); root.update(createElement(Harness, { filePath: '/tmp/second.txt' })); });
    await act(async () => { finish(new Response('old', { headers: { 'x-file-version': 'a'.repeat(64) } })); await assert.rejects(pending, { name: 'AbortError' }); });
    assert.equal(editor.editMode, false);
    assert.equal(editor.editContent, '');
    assert.equal(editor.editLoading, false);
    await act(async () => { root.unmount(); });
  });
  it('cancels the body of an old edit response after changing files', async () => {
    let finish!: (response: Response) => void;
    let cancelled = false;
    globalThis.fetch = (async () => new Promise<Response>(resolve => { finish = resolve; })) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness({ file }: { file: string }) {
      const current = useFileEdit({ filePath: file, secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness, { file: '/tmp/one.txt' })); });
    let pending!: Promise<void>;
    await act(async () => { pending = editor.handleEnterEdit(); });
    await act(async () => { editor.resetEditState(); root.update(createElement(Harness, { file: '/tmp/two.txt' })); });
    const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    await act(async () => { finish(new Response(body, { headers: { 'x-file-version': 'a'.repeat(64) } })); await assert.rejects(pending, { name: 'AbortError' }); });
    assert.equal(cancelled, true);
    await act(async () => { root.unmount(); });
  });
  it('does not prompt or load an oversized file after switching sessions', async () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    let prompts = 0;
    let finish!: (response: Response) => void;
    let calls = 0;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { confirm: () => { prompts++; return true; } } });
    globalThis.fetch = (async () => { calls++; return new Promise<Response>(resolve => { finish = resolve; }); }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness({ sessionId }: { sessionId: string }) {
      const current = useFileEdit({ filePath: '/tmp/file.txt', secureMode: true, sessionId });
      useEffect(() => { editor = current; });
      return null;
    }
    try {
      await act(async () => { root = create(createElement(Harness, { sessionId: 'one' })); });
      let pending!: Promise<void>;
      await act(async () => { pending = editor.handleEnterEdit(); });
      await act(async () => { root.update(createElement(Harness, { sessionId: 'two' })); });
      await act(async () => { editor.resetEditState(); root.update(createElement(Harness, { sessionId: 'one' })); });
      await act(async () => { finish(new Response(null, { status: 413 })); await assert.rejects(pending, { name: 'AbortError' }); });
      assert.equal(prompts, 0);
      assert.equal(calls, 1);
    } finally {
      if (root) await act(async () => { root.unmount(); });
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
  it('requires confirmation before loading an oversized file for editing', async () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const requests: string[] = [];
    let accepted = false;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { confirm: () => accepted } });
    globalThis.fetch = (async input => {
      const url = String(input);
      requests.push(url);
      return url.includes('mode=edit')
        ? new Response('large text', { headers: { 'x-file-version': 'a'.repeat(64) } })
        : new Response(null, { status: 200, headers: { 'x-preview-status': 'too-large' } });
    }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/file.txt', secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    try {
      await act(async () => { root = create(createElement(Harness)); });
      await act(async () => { await assert.rejects(editor.handleEnterEdit(), { name: 'AbortError' }); });
      assert.equal(editor.editMode, false);
      assert.equal(editor.editLoading, false);
      assert.equal(requests.length, 1);
      accepted = true;
      await act(async () => { await editor.handleEnterEdit(); });
      assert.equal(editor.editContent, 'large text');
      assert.match(requests[2], /mode=edit/);
      accepted = false;
      await act(async () => { await editor.handleConflictReload(); });
      assert.equal(editor.editContent, 'large text');
      assert.match(requests[3], /mode=edit/);
    } finally {
      if (root) await act(async () => { root.unmount(); });
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
  it('requires a fresh large-file confirmation after changing files', async () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    let prompts = 0;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { confirm: () => { prompts++; return true; } } });
    globalThis.fetch = (async input => String(input).includes('mode=edit')
      ? new Response('large', { headers: { 'x-file-version': 'a'.repeat(64) } })
      : new Response(null, { status: 413 })) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness({ file }: { file: string }) {
      const current = useFileEdit({ filePath: file, secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    try {
      await act(async () => { root = create(createElement(Harness, { file: '/tmp/one.txt' })); });
      await act(async () => { await editor.handleEnterEdit(); });
      await act(async () => { editor.resetEditState(); root.update(createElement(Harness, { file: '/tmp/two.txt' })); });
      await act(async () => { await editor.handleEnterEdit(); });
      assert.equal(prompts, 2);
    } finally {
      if (root) await act(async () => { root.unmount(); });
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
  it('retains the draft on conflict and retries only with the latest version', async () => {
    const initial = 'a'.repeat(64), changed = 'b'.repeat(64), newer = 'c'.repeat(64);
    const writes: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input, init) => {
      if (String(input).startsWith('/api/files/secure-preview?')) return new Response('original', { headers: { 'x-file-version': initial } });
      writes.push(JSON.parse(String(init?.body)));
      if (writes.length === 1) return Response.json({ status: 'conflict', currentVersion: changed }, { status: 409 });
      if (writes.length === 2) return Response.json({ status: 'conflict', currentVersion: newer }, { status: 409 });
      return Response.json({ status: 'saved', version: 'd'.repeat(64) });
    }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/file.txt', secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { await editor.handleEnterEdit(); });
    await act(async () => { editor.handleContentChange('draft'); });
    await act(async () => { await editor.handleSave(); });
    assert.equal(editor.dirty, true);
    assert.equal(editor.editContent, 'draft');
    assert.equal(editor.conflictVersion, changed);
    await act(async () => { await editor.handleConflictOverwrite(); });
    assert.equal(editor.conflictVersion, newer);
    assert.equal(editor.editContent, 'draft');
    await act(async () => { await editor.handleConflictOverwrite(); });
    assert.deepEqual(writes.map(write => write.version), [initial, changed, newer]);
    assert.equal(editor.dirty, false);
    assert.equal(editor.conflictVersion, undefined);
    await act(async () => { root.unmount(); });
  });
  it('keeps the draft when the save request exceeds the server limit', async () => {
    globalThis.fetch = (async input => String(input).startsWith('/api/files/secure-preview?')
      ? new Response('original', { headers: { 'x-file-version': 'a'.repeat(64) } })
      : new Response(null, { status: 413 })) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/file.txt', secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { await editor.handleEnterEdit(); });
    await act(async () => { editor.handleContentChange('draft'); });
    await act(async () => { await assert.rejects(editor.handleSave()); });
    assert.equal(editor.editContent, 'draft');
    assert.equal(editor.dirty, true);
    assert.equal(editor.editSaving, false);
    await act(async () => { root.unmount(); });
  });
  it('preserves the draft if conflict reload fails', async () => {
    let reads = 0;
    globalThis.fetch = (async input => {
      if (String(input).startsWith('/api/files/secure-preview?')) {
        return ++reads === 1 ? new Response('original', { headers: { 'x-file-version': 'a'.repeat(64) } }) : new Response(null, { status: 403 });
      }
      return Response.json({ status: 'conflict', currentVersion: 'b'.repeat(64) }, { status: 409 });
    }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/file.txt', secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { await editor.handleEnterEdit(); });
    await act(async () => { editor.handleContentChange('draft'); });
    await act(async () => { await editor.handleSave(); });
    await act(async () => { await assert.rejects(editor.handleConflictReload()); });
    assert.equal(editor.editContent, 'draft');
    assert.equal(editor.dirty, true);
    assert.equal(editor.editLoading, false);
    assert.equal(editor.conflictVersion, 'b'.repeat(64));
    await act(async () => { root.unmount(); });
  });
  it('preserves the draft and conflict version if overwrite fails', async () => {
    let writes = 0;
    globalThis.fetch = (async input => {
      if (String(input).startsWith('/api/files/secure-preview?')) return new Response('original', { headers: { 'x-file-version': 'a'.repeat(64) } });
      return ++writes === 1 ? Response.json({ status: 'conflict', currentVersion: 'b'.repeat(64) }, { status: 409 }) : Response.json({ error: 'Unavailable' }, { status: 403 });
    }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/file.txt', secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { await editor.handleEnterEdit(); });
    await act(async () => { editor.handleContentChange('draft'); });
    await act(async () => { await editor.handleSave(); });
    await act(async () => { await assert.rejects(editor.handleConflictOverwrite()); });
    assert.equal(editor.editContent, 'draft');
    assert.equal(editor.dirty, true);
    assert.equal(editor.conflictVersion, 'b'.repeat(64));
    await act(async () => { root.unmount(); });
  });
  it('refuses secure editing without a session', async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response(); }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/file.txt', secureMode: true });
      useEffect(() => { editor = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { await assert.rejects(editor.handleEnterEdit(), /unavailable/i); });
    assert.equal(calls, 0);
    await act(async () => { root.unmount(); });
  });
  it('preserves a UTF-8 BOM and refuses invalid UTF-8 or binary data', async () => {
    let bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61]);
    globalThis.fetch = (async () => new Response(bytes, { headers: { 'x-file-version': 'a'.repeat(64) } })) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/file.txt', secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { await editor.handleEnterEdit(); });
    assert.equal(editor.editContent, '\ufeffa');
    bytes = new Uint8Array([0xff]);
    await act(async () => { await assert.rejects(editor.handleEnterEdit()); });
    assert.equal(editor.editContent, '\ufeffa');
    bytes = new Uint8Array([0x61, 0, 0x62]);
    await act(async () => { await assert.rejects(editor.handleEnterEdit()); });
    assert.equal(editor.editContent, '\ufeffa');
    await act(async () => { root.unmount(); });
  });
  it('reloads a clean editor but preserves a draft typed during an external refresh', async () => {
    let calls = 0;
    let finishRefresh!: (response: Response) => void;
    globalThis.fetch = (async () => {
      calls++;
      if (calls === 1) return new Response('original', { headers: { 'x-file-version': 'a'.repeat(64) } });
      if (calls === 2) return new Response('external one', { headers: { 'x-file-version': 'b'.repeat(64) } });
      return new Promise<Response>(resolve => { finishRefresh = resolve; });
    }) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/file.txt', secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness)); });
    await act(async () => { await editor.handleEnterEdit(); });
    await act(async () => { await editor.handleExternalChange(); });
    assert.equal(editor.editContent, 'external one');
    assert.equal(editor.dirty, false);
    let refresh!: Promise<void>;
    await act(async () => { refresh = editor.handleExternalChange(); });
    await act(async () => { editor.handleContentChange('my draft'); });
    await act(async () => { finishRefresh(new Response('external two', { headers: { 'x-file-version': 'c'.repeat(64) } })); await refresh; });
    assert.equal(editor.editContent, 'my draft');
    assert.equal(editor.dirty, true);
    assert.equal(editor.conflictVersion, 'c'.repeat(64));
    await act(async () => { root.unmount(); });
  });
  it('does not silently load or prompt for an externally enlarged file', async () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    let prompts = 0;
    let calls = 0;
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { confirm: () => { prompts++; return true; } } });
    globalThis.fetch = (async () => ++calls === 1
      ? new Response('original', { headers: { 'x-file-version': 'a'.repeat(64) } })
      : new Response(null, { status: 413 })) as typeof fetch;
    let editor!: ReturnType<typeof useFileEdit>;
    let root!: ReactTestRenderer;
    function Harness() {
      const current = useFileEdit({ filePath: '/tmp/file.txt', secureMode: true, sessionId: 'session' });
      useEffect(() => { editor = current; });
      return null;
    }
    try {
      await act(async () => { root = create(createElement(Harness)); });
      await act(async () => { await editor.handleEnterEdit(); });
      await act(async () => { editor.handleContentChange('draft'); });
      await act(async () => { await editor.handleExternalChange(); });
      assert.equal(prompts, 0);
      assert.equal(editor.editContent, 'draft');
      assert.equal(editor.conflictVersion, null);
    } finally {
      if (root) await act(async () => { root.unmount(); });
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  });
});
