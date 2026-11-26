import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) => originalFetch(input, {
  ...init,
  signal: init.signal ?? AbortSignal.timeout(30000),
});

const standalone = path.resolve(process.env.ZERONE_PREVIEW_STANDALONE_ROOT || '.next/standalone');
if (!existsSync(path.join(standalone, 'server.js'))) throw new Error('Build the standalone application before running this test');
const directory = mkdtempSync(path.join(os.tmpdir(), 'zerone-preview-standalone-test-'));
const workspace = path.join(directory, 'workspace');
mkdirSync(workspace);
const file = path.join(workspace, 'example.txt');
writeFileSync(file, 'original');
const secret = randomBytes(32).toString('hex');
const listener = createServer();
await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
const address = listener.address();
if (!address || typeof address === 'string') throw new Error('Unable to allocate a test port');
const port = address.port;
await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
const origin = `http://127.0.0.1:${port}`;
const env = {
  PATH: process.env.PATH, TMPDIR: os.tmpdir(),
  SYSTEMROOT: process.env.SYSTEMROOT, WINDIR: process.env.WINDIR,
  ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'production', HOSTNAME: '127.0.0.1', PORT: String(port),
  ZERONE_WS_PORT: '0', ZERONE_DATA_DIR: path.join(directory, 'data'), ZERONE_PREVIEW_REQUEST_CREDENTIAL: secret,
  ZERONE_PREVIEW_TEST_DIRECTORY: directory,
  NODE_OPTIONS: `--require=${JSON.stringify(path.resolve('scripts/test-preview-isolated-home.cjs'))}`,
};
const child = spawn(process.execPath, ['server.js'], { cwd: standalone, env, stdio: ['ignore', 'pipe', 'pipe'] });
let diagnostics = '';
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
  diagnostics = (diagnostics + String(chunk)).slice(-4000);
});

function signedHeaders(method, requestUrl, body) {
  const timestamp = String(Date.now());
  const nonce = randomBytes(16).toString('hex');
  const normalized = new URL(requestUrl);
  normalized.hostname = 'localhost';
  const digest = body === undefined ? undefined : createHash('sha256').update(body).digest('hex');
  const message = `${timestamp}\n${nonce}\n${method}\n${normalized.href}${digest ? `\n${digest}` : ''}`;
  const signature = createHmac('sha256', Buffer.from(secret, 'hex')).update(message).digest('hex');
  return { 'x-zerone-preview-credential': `${timestamp}.${nonce}.${signature}`, ...(digest ? { 'x-zerone-preview-body-digest': digest } : {}) };
}

try {
  let ready = false;
  for (let i = 0; i < 150 && !ready; i++) {
    if (child.exitCode !== null) throw new Error(`Standalone server exited: ${child.exitCode}`);
    try { ready = (await fetch(`${origin}/api/chat/sessions`, { signal: AbortSignal.timeout(1000) })).ok; } catch { /* startup */ }
    if (!ready) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, `Standalone server did not start: ${diagnostics.replaceAll(secret, '[redacted]')}`);
  const page = await fetch(`${origin}/preview`);
  assert.equal(page.status, 200);
  const csp = page.headers.get('content-security-policy') ?? '';
  const connectDirective = csp.split(';').map(part => part.trim()).find(part => part.startsWith('connect-src '));
  assert.ok(connectDirective?.split(/\s+/).includes('blob:'), 'PDF preview requires blob: in the actual connect-src response');
  await page.body?.cancel();
  const worker = await fetch(`${origin}/vendor/pdfjs/pdf.worker.min.mjs`);
  assert.equal(worker.status, 200, 'Packaged PDF.js worker must be served locally');
  assert.match(worker.headers.get('content-type') ?? '', /javascript/i);
  await worker.body?.cancel();
  const sessionResponse = await fetch(`${origin}/api/chat/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ working_directory: workspace }) });
  assert.equal(sessionResponse.status, 201);
  const { session } = await sessionResponse.json();
  assert.ok(session.workspace_directory?.startsWith(`${directory}${path.sep}`), 'Fixture session must use the isolated directory');
  const readUrl = `${origin}/api/files/secure-preview?${new URLSearchParams({ session: session.id, path: file })}`;
  assert.equal((await fetch(readUrl)).status, 403);
  const readHeaders = signedHeaders('GET', readUrl);
  const read = await fetch(readUrl, { headers: readHeaders });
  assert.equal(read.status, 200);
  assert.equal(await read.text(), 'original');
  assert.equal((await fetch(readUrl, { headers: readHeaders })).status, 403);
  const version = read.headers.get('x-file-version');
  assert.match(version ?? '', /^[0-9a-f]{64}$/);
  const body = Buffer.from('updated');
  const saveUrl = `${origin}/api/files/secure-preview-save?${new URLSearchParams({ stream: '1', session: session.id, path: file, version })}`;
  const saved = await fetch(saveUrl, { method: 'POST', headers: signedHeaders('POST', saveUrl, body), body });
  assert.equal(saved.status, 200);
  assert.equal(readFileSync(file, 'utf8'), 'updated');
  assert.equal((await fetch(saveUrl, { method: 'POST', headers: signedHeaders('POST', saveUrl, body), body })).status, 409);
  if (process.env.ZERONE_PREVIEW_ELECTRON_INTEGRATION === '1') {
    const payloadBytes = Number(process.env.ZERONE_PREVIEW_INTEGRATION_BYTES || 9 * 1024 * 1024);
    assert.ok(Number.isSafeInteger(payloadBytes) && payloadBytes > 8 * 1024 * 1024 && payloadBytes <= 128 * 1024 * 1024, 'Invalid integration payload size');
    const electronEnv = { ...process.env, ZERONE_PREVIEW_ELECTRON_FIXTURE: JSON.stringify({ secret, session: session.id, file, targetPort: port, payloadBytes }) };
    delete electronEnv.ELECTRON_RUN_AS_NODE;
    const electron = spawn(process.execPath, [path.resolve('scripts/test-preview-electron-standalone.cjs')], { env: electronEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [electron.stdout, electron.stderr]) stream.on('data', chunk => { output = (output + String(chunk)).slice(-4000); });
    const timer = setTimeout(() => electron.kill('SIGKILL'), 60000);
    let exit;
    try {
      exit = await new Promise((resolve, reject) => { electron.once('error', reject); electron.once('exit', resolve); });
    } finally {
      clearTimeout(timer);
    }
    assert.equal(exit, 0, `Electron integration failed: ${output.replaceAll(secret, '[redacted]')}`);
    const written = readFileSync(file);
    assert.equal(written.length, payloadBytes);
    assert.ok(written.every(byte => byte === 120));
    console.log(output.trim());
  }
  console.log('Standalone preview authentication, replay protection, save and conflict passed');
} finally {
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await new Promise(resolve => child.once('exit', resolve));
    clearTimeout(timer);
  }
  rmSync(directory, { recursive: true, force: true });
}
