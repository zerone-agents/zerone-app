import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useSecurePreviewSource, type SecurePreviewSource } from '../../hooks/useSecurePreviewSource';

describe('secure preview source', () => {
  const originalFetch = globalThis.fetch;
  after(() => { globalThis.fetch = originalFetch; });
  it('ignores a late response after changing sessions and retains the matching version', async () => {
    const pending: Array<(response: Response) => void> = [];
    globalThis.fetch = (() => new Promise<Response>(resolve => pending.push(resolve))) as typeof fetch;
    let current!: SecurePreviewSource;
    let root!: ReactTestRenderer;
    function Harness({ session }: { session: string }) {
      const source = useSecurePreviewSource(session, '/tmp/file.txt', true);
      useEffect(() => { current = source; });
      return null;
    }
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => { root = create(createElement(Harness, { session: 'first' })); });
    await act(async () => { root.update(createElement(Harness, { session: 'second' })); });
    await act(async () => { pending[1](new Response('new', { headers: { 'x-file-version': 'a'.repeat(64) } })); });
    assert.equal(current.status, 'ready');
    await act(async () => { pending[0](new Response('old', { headers: { 'x-file-version': 'b'.repeat(64) } })); });
    assert.equal(current.status, 'ready');
    if (current.status !== 'ready') throw new Error('Expected loaded source');
    assert.equal(await current.file.text(), 'new');
    assert.equal(current.version, 'a'.repeat(64));
    await act(async () => { root.unmount(); });
  });
  it('cancels a late response body after changing files', async () => {
    const pending: Array<(response: Response) => void> = [];
    globalThis.fetch = (() => new Promise<Response>(resolve => pending.push(resolve))) as typeof fetch;
    let cancelled = false;
    let root!: ReactTestRenderer;
    function Harness({ file }: { file: string }) {
      useSecurePreviewSource('session', file, true);
      return null;
    }
    await act(async () => { root = create(createElement(Harness, { file: '/tmp/old.txt' })); });
    await act(async () => { root.update(createElement(Harness, { file: '/tmp/new.txt' })); });
    const oldBody = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    await act(async () => { pending[0](new Response(oldBody, { headers: { 'x-file-version': 'a'.repeat(64) } })); });
    assert.equal(cancelled, true);
    await act(async () => { root.unmount(); });
  });
  it('fails closed when the version token is missing', async () => {
    globalThis.fetch = (async () => new Response('content')) as typeof fetch;
    let current!: SecurePreviewSource;
    let root!: ReactTestRenderer;
    function Harness() {
      const source = useSecurePreviewSource('session', '/tmp/file.txt', true);
      useEffect(() => { current = source; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness)); });
    assert.equal(current.status, 'error');
    await act(async () => { root.unmount(); });
  });
  it('distinguishes an authorized file exceeding the preview limit', async () => {
    globalThis.fetch = (async () => new Response(null, { status: 200, headers: { 'x-preview-status': 'too-large' } })) as typeof fetch;
    let current!: SecurePreviewSource;
    let root!: ReactTestRenderer;
    function Harness() {
      const source = useSecurePreviewSource('session', '/tmp/large', true);
      useEffect(() => { current = source; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness)); });
    assert.equal(current.status, 'too-large');
    await act(async () => { root.unmount(); });
  });
  it('distinguishes an unsafe format and resets it when the file changes', async () => {
    const pending: Array<(response: Response) => void> = [];
    globalThis.fetch = (() => new Promise<Response>(resolve => pending.push(resolve))) as typeof fetch;
    let current!: SecurePreviewSource;
    let root!: ReactTestRenderer;
    function Harness({ file }: { file: string }) {
      const source = useSecurePreviewSource('session', file, true);
      useEffect(() => { current = source; });
      return null;
    }
    const readCurrent = (): SecurePreviewSource => current;
    await act(async () => { root = create(createElement(Harness, { file: '/tmp/bad.zip' })); });
    await act(async () => { pending[0](new Response(null, { status: 422 })); });
    assert.equal(readCurrent().status, 'unsupported');
    await act(async () => { root.update(createElement(Harness, { file: '/tmp/good.txt' })); });
    assert.equal(readCurrent().status, 'loading');
    await act(async () => { pending[1](new Response('good', { headers: { 'x-file-version': 'a'.repeat(64) } })); });
    assert.equal(readCurrent().status, 'ready');
    await act(async () => { root.unmount(); });
  });
  it('distinguishes a changing file from an authorization failure', async () => {
    globalThis.fetch = (async () => new Response(null, { status: 409 })) as typeof fetch;
    let current!: SecurePreviewSource;
    let root!: ReactTestRenderer;
    function Harness() {
      const source = useSecurePreviewSource('session', '/tmp/changing.txt', true);
      useEffect(() => { current = source; });
      return null;
    }
    await act(async () => { root = create(createElement(Harness)); });
    assert.equal(current.status, 'changed');
    await act(async () => { root.unmount(); });
  });
  it('retries using the current session and file scope', async () => {
    const requests: string[] = [];
    globalThis.fetch = (async input => { requests.push(String(input)); return new Response(null, { status: 409 }); }) as typeof fetch;
    let root!: ReactTestRenderer;
    function Harness({ session, revision }: { session: string; revision: number }) {
      useSecurePreviewSource(session, '/tmp/file.txt', true, revision);
      return null;
    }
    await act(async () => { root = create(createElement(Harness, { session: 'first', revision: 0 })); });
    await act(async () => { root.update(createElement(Harness, { session: 'second', revision: 0 })); });
    await act(async () => { root.update(createElement(Harness, { session: 'second', revision: 1 })); });
    assert.equal(requests.length, 3);
    assert.equal(new URL(requests[2], 'http://localhost').searchParams.get('session'), 'second');
    assert.equal(new URL(requests[2], 'http://localhost').searchParams.get('path'), '/tmp/file.txt');
    await act(async () => { root.unmount(); });
  });
  it('does not reuse old bytes when preview is disabled and re-enabled', async () => {
    const pending: Array<(response: Response) => void> = [];
    globalThis.fetch = (() => new Promise<Response>(resolve => pending.push(resolve))) as typeof fetch;
    let current!: SecurePreviewSource;
    let root!: ReactTestRenderer;
    function Harness({ enabled }: { enabled: boolean }) {
      const source = useSecurePreviewSource('session', '/tmp/file.txt', enabled);
      useEffect(() => { current = source; });
      return null;
    }
    const readCurrent = (): SecurePreviewSource => current;
    await act(async () => { root = create(createElement(Harness, { enabled: true })); });
    await act(async () => { pending[0](new Response('old', { headers: { 'x-file-version': 'a'.repeat(64) } })); });
    assert.equal(readCurrent().status, 'ready');
    await act(async () => { root.update(createElement(Harness, { enabled: false })); });
    assert.equal(readCurrent().status, 'idle');
    await act(async () => { root.update(createElement(Harness, { enabled: true })); });
    assert.equal(readCurrent().status, 'loading');
    await act(async () => { pending[1](new Response('new', { headers: { 'x-file-version': 'b'.repeat(64) } })); });
    const result = readCurrent();
    assert.equal(result.status, 'ready');
    if (result.status !== 'ready') throw new Error('Expected loaded source');
    assert.equal(await result.file.text(), 'new');
    await act(async () => { root.unmount(); });
  });
});
