/* eslint-disable @typescript-eslint/no-require-imports -- Electron loads this test entry as CommonJS. */
// Exercise the production webRequest interceptor in a real, isolated Electron
// renderer. Authentication is simulated; this is not a login or UI test.
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, session } = require('electron');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-electron-preview-'));
app.setPath('userData', temporary);
app.setPath('sessionData', temporary);
app.commandLine.appendSwitch('disk-cache-dir', path.join(temporary, 'cache'));

function loadBundled(file) {
  const result = esbuild.buildSync({ entryPoints: [path.join(root, file)], bundle: true, platform: 'node', format: 'cjs', write: false, external: ['electron'] });
  const loaded = new Module(path.join(root, 'scripts', 'preview-test-bundle.cjs'), module);
  loaded.filename = path.join(root, 'scripts', 'preview-test-bundle.cjs');
  loaded.paths = module.paths;
  loaded._compile(result.outputFiles[0].text, loaded.filename);
  return loaded.exports;
}

const { installPreviewRequestInterceptor } = loadBundled('electron/preview-request-interceptor.ts');
const { PreviewRequestProofVerifier } = loadBundled('src/lib/preview-request-proof.ts');
const secret = randomBytes(32).toString('hex');
const verifier = new PreviewRequestProofVerifier(secret);
let port;
let window;
let untrustedWindow;
let authenticated = true;
const completed = new Set();
let resolveDone;
let rejectDone;
const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
const server = http.createServer(async (req, res) => {
  try {
    const route = new URL(req.url, `http://127.0.0.1:${port}`).pathname;
    if (route === '/preview' || route === '/iframe') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html>${req.url === '/preview' ? '<iframe src="/iframe"></iframe>' : ''}<script>
        (async () => {
          const mode = location.pathname === '/iframe' ? 'frame' : new URLSearchParams(location.search).get('mode') || 'trusted';
          const headers = {'x-test-source': mode, 'x-zerone-preview-credential': 'forged', 'x-zerone-preview-body-digest': 'forged'};
          const read = await fetch('/api/files/secure-preview', {headers});
          const save = await fetch('/api/files/secure-preview-save', {method: 'POST', headers, body: 'updated content'});
          const large = mode === 'trusted' ? await fetch('/api/files/secure-preview-save?large=1', {method: 'POST', headers, body: new TextEncoder().encode('x'.repeat(9 * 1024 * 1024))}) : null;
          const redirect = await fetch('/api/files/secure-attachment?redirect=1', {headers});
          await fetch('/test-result?mode=' + mode + '&read=' + read.status + '&save=' + save.status + '&large=' + (large?.status ?? 0) + '&redirect=' + redirect.status);
        })().catch(() => fetch('/test-result?error=1'));
      </script>`);
      return;
    }
    if (req.url?.startsWith('/test-result?')) {
      const result = new URL(req.url, `http://127.0.0.1:${port}`);
      const mode = result.searchParams.get('mode');
      assert.ok(['trusted', 'untrusted', 'signedout', 'frame'].includes(mode));
      assert.equal(result.searchParams.get('read'), mode === 'trusted' ? '200' : '403');
      assert.equal(result.searchParams.get('save'), mode === 'trusted' ? '200' : '403');
      assert.equal(result.searchParams.get('large'), mode === 'trusted' ? '200' : '0');
      assert.equal(result.searchParams.get('redirect'), mode === 'trusted' ? '200' : '403');
      res.end('ok');
      completed.add(mode);
      if (completed.size === 3 && !completed.has('signedout')) {
        authenticated = false;
        void window.loadURL(`http://127.0.0.1:${port}/preview?mode=signedout`).catch(rejectDone);
      }
      if (completed.size === 4) resolveDone();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const digest = req.method === 'POST' ? createHash('sha256').update(body).digest('hex') : undefined;
    const proof = req.headers['x-zerone-preview-credential'];
    const digestHeader = req.headers['x-zerone-preview-body-digest'];
    if (req.url === '/redirect-target') {
      assert.equal(proof, undefined);
      assert.equal(digestHeader, undefined);
      res.writeHead(200); res.end('ok');
      return;
    }
    if (req.headers['x-test-source'] !== 'trusted') {
      assert.equal(proof, undefined);
      assert.equal(digestHeader, undefined);
    }
    const expectedBody = req.url === '/api/files/secure-preview-save?large=1'
      ? body.length === 9 * 1024 * 1024 && body.every(byte => byte === 120)
      : body.toString() === 'updated content';
    const valid = typeof proof === 'string' && verifier.consume(proof, req.method, `http://127.0.0.1:${port}${req.url}`, digest)
      && (req.method !== 'POST' || (digestHeader === digest && expectedBody));
    if (valid && req.url === '/api/files/secure-attachment?redirect=1') {
      res.writeHead(302, { location: '/redirect-target' }); res.end();
      return;
    }
    res.writeHead(valid ? 200 : 403);
    res.end(valid ? 'ok' : 'denied');
  } catch (error) { if (!res.headersSent) res.writeHead(500); res.end(); rejectDone(error); }
});

async function run() {
  await app.whenReady();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  installPreviewRequestInterceptor(session.defaultSession.webRequest, {
    port: () => port,
    authenticated: () => authenticated,
    trustedWindowIds: () => window ? [window.webContents.id] : [],
    credential: secret,
  });
  window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await window.loadURL(`http://127.0.0.1:${port}/preview`);
  untrustedWindow = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  await untrustedWindow.loadURL(`http://127.0.0.1:${port}/preview?mode=untrusted`);
  let timer;
  try {
    await Promise.race([done, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Electron request test timed out')), 15000); })]);
    console.log('Electron trusted, untrusted, iframe, signed-out, 9 MiB upload and redirect checks passed (authentication simulated)');
  } finally { clearTimeout(timer); }
}

run().then(() => { server.close(); app.quit(); }, error => { console.error(error); server.close(); app.exit(1); });
app.on('will-quit', () => { try { fs.rmSync(temporary, { recursive: true, force: true }); } catch {} });
