/* eslint-disable @typescript-eslint/no-require-imports -- Electron loads this test entry as CommonJS. */
// Run with node scripts/test-browser-policy.cjs.
// Exercise the production session policy on loopback without a logged-in app.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Chromium can still write cache files after the quit event. Let the Node
// parent remove its private profile only once Electron has fully exited.
if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-browser-policy-'));
  let status;
  try {
    const child = spawnSync(require('electron'), [__filename, profile], { stdio: 'inherit', timeout: 35000 });
    if (child.error) throw child.error;
    status = child.status;
  } finally {
    fs.rmSync(profile, { force: true, recursive: true, maxRetries: 3 });
  }
  process.exit(status ?? 1);
}

const { app, BrowserWindow, session } = require('electron');
const { WebSocketServer } = require('ws');
const esbuild = require('esbuild');

const temporary = process.argv[2];
assert.ok(temporary, 'Run node scripts/test-browser-policy.cjs');
app.setPath('userData', temporary);
app.setPath('sessionData', temporary);
app.commandLine.appendSwitch('disk-cache-dir', path.join(temporary, 'cache'));

const protectedHits = [];
const protectedServer = http.createServer((req, res) => {
  protectedHits.push(req.url);
  res.end('ok');
});
protectedServer.on('upgrade', (req, socket) => {
  protectedHits.push(req.url);
  socket.destroy();
});

const site = http.createServer((req, res) => {
  const origin = `http://127.0.0.1:${protectedServer.address().port}`;
  if (req.url === '/redirect') {
    res.writeHead(302, { Location: `${origin}/redirected` });
    return res.end();
  }
  if (req.url === '/worker.js') {
    res.setHeader('Content-Type', 'application/javascript');
    return res.end(`fetch('${origin}/worker', {mode: 'no-cors'}).then(() => postMessage(true), () => postMessage(false))`);
  }
  if (req.url === '/service-worker.js') {
    res.setHeader('Content-Type', 'application/javascript');
    return res.end(`self.onmessage = event => event.waitUntil(fetch('${origin}/service-worker', {mode: 'no-cors'})
      .then(() => event.ports[0].postMessage(true), () => event.ports[0].postMessage(false)))`);
  }
  if (req.url === '/download') res.setHeader('Content-Disposition', 'attachment; filename="test.txt"');
  res.setHeader('Content-Type', 'text/html');
  res.end('<p>Local test page</p>');
});
const sockets = new WebSocketServer({ server: site });

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function run() {
  const bundle = path.join(temporary, 'browser-policy.cjs');
  esbuild.buildSync({
    entryPoints: [path.resolve(__dirname, '../electron/browser-policy.ts')],
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: bundle,
  });
  const { createBrowserSession } = require(bundle);
  await app.whenReady();
  const protectedPort = await listen(protectedServer);
  const sitePort = await listen(site);
  const origin = `http://127.0.0.1:${sitePort}`;
  const protectedOrigin = `http://127.0.0.1:${protectedPort}`;
  const ports = () => [protectedPort];
  const guest = createBrowserSession('project', ports);
  assert.equal(guest.isPersistent(), false);
  assert.notEqual(guest, session.defaultSession);
  assert.equal(guest, createBrowserSession('project', ports));
  assert.notEqual(guest, createBrowserSession('other-project', ports));

  const win = new BrowserWindow({
    show: false,
    webPreferences: { session: guest, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await win.loadURL(origin);
  const results = await win.webContents.executeJavaScript(`(async () => {
    const fetchable = url => fetch(url, { mode: 'no-cors' }).then(() => true, () => false);
    const canConnect = port => new Promise(resolve => {
      const socket = new WebSocket('ws://127.0.0.1:' + port + '/socket');
      socket.onopen = () => { socket.close(); resolve(true); };
      socket.onerror = () => resolve(false);
    });
    const worker = new Promise((resolve, reject) => {
      const worker = new Worker('/worker.js');
      worker.onmessage = event => { worker.terminate(); resolve(event.data); };
      worker.onerror = reject;
    });
    await navigator.serviceWorker.register('/service-worker.js');
    const { active } = await navigator.serviceWorker.ready;
    const channel = new MessageChannel();
    const serviceWorker = new Promise(resolve => { channel.port1.onmessage = event => resolve(event.data); });
    active.postMessage('test', [channel.port2]);
    return {
      localHttp: await fetchable('/local'),
      localSocket: await canConnect(${sitePort}),
      protectedHttp: await fetchable('${protectedOrigin}/api'),
      protectedSocket: await canConnect(${protectedPort}),
      redirect: await fetchable('/redirect'),
      worker: await worker,
      serviceWorker: await serviceWorker,
      notifications: Notification.permission,
    };
  })()`);
  assert.deepEqual(results, {
    localHttp: true, localSocket: true, protectedHttp: false, protectedSocket: false,
    redirect: false, worker: false, serviceWorker: false, notifications: 'denied',
  });

  const downloadDenied = new Promise(resolve => guest.once('will-download', event => {
    resolve(event.defaultPrevented);
    event.preventDefault();
  }));
  await win.webContents.executeJavaScript("location.assign('/download')");
  assert.equal(await downloadDenied, true);
  await assert.rejects(win.loadURL(`${origin}/redirect`), /ERR_BLOCKED_BY_CLIENT/);
  assert.deepEqual(protectedHits, []);
  assert.equal((await session.defaultSession.fetch(`${protectedOrigin}/host`)).status, 200);
  assert.deepEqual(protectedHits, ['/host']);
  win.destroy();
  console.log('Browser session isolation, HTTP, WebSocket, redirects, worker, service worker, permissions and download checks passed');
}

const timeout = setTimeout(() => finish(new Error('Browser session test timed out')), 25000);
function finish(error) {
  clearTimeout(timeout);
  if (error) console.error(error);
  sockets.close();
  site.close();
  protectedServer.close();
  app.exit(error ? 1 : 0);
}
run().then(() => finish(), finish);
