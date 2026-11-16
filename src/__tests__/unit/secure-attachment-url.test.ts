import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { attachSecureFileOrMention, readSecureSessionAttachment, secureAttachmentUrl } from '../../lib/secure-attachment-url';

describe('secure attachment URL', () => {
  const originalFetch = globalThis.fetch;
  after(() => { globalThis.fetch = originalFetch; });
  it('includes a session and exact path, without a client-chosen base directory', () => {
    const result = secureAttachmentUrl('session a', '/work/a & b.txt');
    assert.ok(result);
    const url = new URL(result, 'http://127.0.0.1');
    assert.equal(url.pathname, '/api/files/secure-attachment');
    assert.equal(url.searchParams.get('session'), 'session a');
    assert.equal(url.searchParams.get('path'), '/work/a & b.txt');
    assert.equal(url.searchParams.has('baseDir'), false);
  });
  it('fails closed without a session or path', () => {
    assert.equal(secureAttachmentUrl('', '/work/file'), undefined);
    assert.equal(secureAttachmentUrl('session', ''), undefined);
  });
  it('returns no attachment without a session and makes no request', async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response(); }) as typeof fetch;
    assert.equal(await readSecureSessionAttachment('', '/work/file', () => true), undefined);
    assert.equal(calls, 0);
  });
  it('attaches a file or falls back to a mention only for the current session', async () => {
    const events: string[] = [];
    const attach = (file: File) => { events.push(`file:${file.name}`); };
    const mention = () => { events.push('mention'); };
    await attachSecureFileOrMention(async () => new File(['a'], 'a.txt'), () => true, attach, mention);
    await attachSecureFileOrMention(async () => undefined, () => true, attach, mention);
    await attachSecureFileOrMention(async () => { throw new Error('unavailable'); }, () => true, attach, mention);
    await attachSecureFileOrMention(async () => undefined, () => false, attach, mention);
    await attachSecureFileOrMention(async () => new File(['b'], 'b.txt'), () => false, attach, mention);
    await attachSecureFileOrMention(async () => { throw new Error('cancelled'); }, () => false, attach, mention);
    assert.deepEqual(events, ['file:a.txt', 'mention', 'mention']);
  });
  it('rejects invalid size limits before requesting a file', async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response(); }) as typeof fetch;
    for (const limit of [-1, Infinity, NaN, 1.5]) {
      await assert.rejects(readSecureSessionAttachment('session', '/work/file', () => true, limit), RangeError);
    }
    assert.equal(calls, 0);
  });
  it('preserves the filename and media type and ignores a stale session response', async () => {
    let finish!: (response: Response) => void;
    globalThis.fetch = (() => new Promise<Response>(resolve => { finish = resolve; })) as typeof fetch;
    let current = 'one';
    const stale = readSecureSessionAttachment('one', '/work/file.pdf', () => current === 'one');
    current = 'two';
    finish(new Response('data', { headers: { 'content-type': 'application/pdf' } }));
    assert.equal(await stale, undefined);
    const fresh = readSecureSessionAttachment('two', 'C:\\work\\file.pdf', () => current === 'two');
    finish(new Response('data', { headers: { 'content-type': 'application/pdf' } }));
    const file = await fresh;
    assert.equal(file?.name, 'file.pdf');
    assert.equal(file?.type, 'application/pdf');
    assert.equal(await file?.text(), 'data');
  });
  it('ignores a pending response after leaving and returning to the same session', async () => {
    let finish!: (response: Response) => void;
    globalThis.fetch = (() => new Promise<Response>(resolve => { finish = resolve; })) as typeof fetch;
    let generation = 1;
    const expected = generation;
    const pending = readSecureSessionAttachment('one', '/work/file.pdf', () => generation === expected);
    generation += 2;
    finish(new Response('data', { headers: { 'content-type': 'application/pdf' } }));
    assert.equal(await pending, undefined);
  });
  it('cancels a bounded attachment read when it exceeds the limit', async () => {
    let cancelled = false;
    globalThis.fetch = (async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(8)); },
      cancel() { cancelled = true; },
    }))) as typeof fetch;
    assert.equal(await readSecureSessionAttachment('one', '/work/file.png', () => true, 10), undefined);
    assert.equal(cancelled, true);
  });
  it('forwards cancellation to the attachment request', async () => {
    const controller = new AbortController();
    let observed: AbortSignal | null | undefined;
    globalThis.fetch = (async (_input, init) => {
      observed = init?.signal;
      return new Response('data');
    }) as typeof fetch;
    await readSecureSessionAttachment('one', '/work/file', () => true, 10, controller.signal);
    assert.equal(observed, controller.signal);
  });
  it('cancels the response body when access is denied', async () => {
    let cancelled = false;
    globalThis.fetch = (async () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(1)); },
      cancel() { cancelled = true; },
    }), { status: 403 })) as typeof fetch;
    await assert.rejects(readSecureSessionAttachment('one', '/work/file', () => true));
    assert.equal(cancelled, true);
  });
});
