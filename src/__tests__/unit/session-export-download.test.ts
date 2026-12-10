import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { downloadSessionExport, sessionExportFilename } from '../../lib/session-export-download';

function browser(t: TestContext) {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const clicks: { href: string; download: string }[] = [];
  const removed: string[] = [];
  const blobs: Blob[] = [];
  const revoked: string[] = [];
  const timers: (() => void)[] = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    body: { append() {} },
    createElement(tag: string) {
      assert.equal(tag, 'a');
      return {
        href: '', download: '',
        click() { clicks.push({ href: this.href, download: this.download }); },
        remove() { removed.push(this.href); },
      };
    },
  } });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  t.mock.method(URL, 'createObjectURL', (blob: Blob) => { blobs.push(blob); return 'blob:export'; });
  t.mock.method(URL, 'revokeObjectURL', (url: string) => { revoked.push(url); });
  t.mock.method(globalThis, 'setTimeout', (fn: () => void) => { timers.push(fn); return 0; });
  return { clicks, removed, blobs, revoked, timers };
}

test('export filenames prefer UTF-8 and safely handle malformed or absent headers', () => {
  assert.equal(sessionExportFilename("attachment; filename=\"fallback.md\"; filename*=UTF-8''%E4%BC%9A%E8%AF%9D.md", 'markdown'), '会话.md');
  assert.equal(sessionExportFilename("attachment; filename=\"fallback.json\"; filename*=UTF-8''%FF", 'json'), 'fallback.json');
  assert.equal(sessionExportFilename('attachment; filename="../secret\\file.json"', 'json'), '.._secret_file.json');
  assert.equal(sessionExportFilename('attachment; filename=".."', 'markdown'), 'conversation.md');
  assert.equal(sessionExportFilename(null, 'json'), 'conversation.json');
});

test('download uses the selected session, format and locale and releases the object URL after click', async t => {
  const ui = browser(t);
  const signal = new AbortController().signal;
  const payload = '# Conversation\n\nUser text';
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/chat/sessions/a%2Fb/export?format=markdown&locale=zh');
    assert.equal(init.signal, signal);
    assert.equal(init.cache, 'no-store');
    return new Response(payload, { headers: { 'Content-Disposition': "attachment; filename*=UTF-8''%E4%BC%9A%E8%AF%9D.md" } });
  });
  await downloadSessionExport({ sessionId: 'a/b', format: 'markdown', locale: 'zh', signal });
  assert.deepEqual(ui.clicks, [{ href: 'blob:export', download: '会话.md' }]);
  assert.equal(await ui.blobs[0].text(), payload);
  assert.deepEqual(ui.removed, ['blob:export']);
  assert.deepEqual(ui.revoked, []);
  assert.equal(ui.timers.length, 1);
  ui.timers[0]();
  assert.deepEqual(ui.revoked, ['blob:export']);
});

test('HTTP errors do not download an error response as a conversation', async t => {
  const ui = browser(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Session not found' }, { status: 404 }));
  await assert.rejects(downloadSessionExport({
    sessionId: 'missing', format: 'json', locale: 'en', signal: new AbortController().signal,
  }), /404/);
  assert.deepEqual(ui.clicks, []);
  assert.deepEqual(ui.blobs, []);
});

test('a cancelled session does not start or download a stale export', async t => {
  const ui = browser(t);
  const controller = new AbortController();
  controller.abort();
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('{}'));
  await assert.rejects(downloadSessionExport({
    sessionId: 'old', format: 'json', locale: 'en', signal: controller.signal,
  }), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(ui.clicks, []);
});

test('navigation while the export body is loading prevents a stale download', async t => {
  const ui = browser(t);
  const controller = new AbortController();
  let finishBody!: (body: Blob) => void;
  const body = new Promise<Blob>(resolve => { finishBody = resolve; });
  const response = new Response('{}');
  t.mock.method(response, 'blob', () => body);
  t.mock.method(globalThis, 'fetch', async () => response);
  const download = downloadSessionExport({ sessionId: 'old', format: 'json', locale: 'en', signal: controller.signal });
  await Promise.resolve();
  controller.abort();
  finishBody(new Blob(['{}']));
  await assert.rejects(download, { name: 'AbortError' });
  assert.deepEqual(ui.clicks, []);
  assert.deepEqual(ui.blobs, []);
});
