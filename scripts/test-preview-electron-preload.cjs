/* eslint-disable @typescript-eslint/no-require-imports -- Electron sandbox preload. */
const { ipcRenderer } = require('electron');

window.addEventListener('DOMContentLoaded', async () => {
  try {
    const page = new URL(location.href);
    const session = page.searchParams.get('session');
    const file = page.searchParams.get('path');
    const size = Number(page.searchParams.get('testBytes'));
    if (!Number.isSafeInteger(size) || size <= 8 * 1024 * 1024 || size > 128 * 1024 * 1024) throw new Error('invalid test size');
    const query = new URLSearchParams({ session, path: file });
    const read = await fetch(`/api/files/secure-preview?${query}`);
    if (!read.ok) throw new Error(`read:${read.status}`);
    const version = read.headers.get('x-file-version');
    if (!version) throw new Error('missing version');
    const params = new URLSearchParams({ session, path: file, version, stream: '1' });
    const body = new TextEncoder().encode('x'.repeat(size));
    const save = await fetch(`/api/files/secure-preview-save?${params}`, { method: 'POST', body });
    if (!save.ok) throw new Error(`save:${save.status}`);
    const stale = await fetch(`/api/files/secure-preview-save?${params}`, { method: 'POST', body: new TextEncoder().encode('stale overwrite') });
    if (stale.status !== 409) throw new Error(`stale-save:${stale.status}`);
    ipcRenderer.send('preview-test-result', 'ok');
  } catch (error) {
    ipcRenderer.send('preview-test-result', error instanceof Error ? error.message : 'unknown error');
  }
});
