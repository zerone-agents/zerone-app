/* eslint-disable @typescript-eslint/no-require-imports -- Electron test entry. */
// node scripts/test-workspace-browser.cjs — exercise the actual preload and guest,
// with no app account, external network, or access to the user's Electron profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');

if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-browser-test-'));
  let child;
  try {
    require('esbuild').buildSync({
      entryPoints: ['electron/workspace-browser.ts', 'electron/preload.ts'],
      bundle: true, platform: 'node', external: ['electron'], outdir: profile,
    });
    child = spawnSync(require('electron'), [__filename, profile], { stdio: 'inherit', timeout: 40000 });
    if (child.error) throw child.error;
  } finally {
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
  process.exit(child.status ?? 1);
}

const { app, BrowserWindow } = require('electron');
const profile = process.argv[2];
app.setPath('userData', profile);
app.setPath('sessionData', profile);
const { WorkspaceBrowser } = require(path.join(profile, 'workspace-browser.js'));

async function until(message, predicate) {
  for (let i = 0; i < 240; i++) {
    if (await predicate()) return;
    await wait(25);
  }
  assert.fail(message);
}

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

async function test() {
  const host = await serve((_req, res) => res.end('<title>Host</title>'));
  const port = host.address().port;
  const origin = 'http://127.0.0.1:' + port;
  const guest = await serve((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: origin + '/private' });
      return res.end();
    }
    if (req.url === '/fail') return req.socket.destroy();
    if (req.url === '/slow') return;
    res.writeHead(200, { 'X-Frame-Options': 'DENY', 'Content-Type': 'text/html' });
    res.end('<title>' + (req.url === '/' ? 'Home' : 'Second') + '</title><input><a href="/two">Two</a>');
  });
  const site = 'http://127.0.0.1:' + guest.address().port;
  const win = new BrowserWindow({
    width: 940, height: 660,
    webPreferences: { preload: path.join(profile, 'preload.js'), sandbox: true, contextIsolation: true },
  });
  const browser = new WorkspaceBrowser(win, () => port, () => null);
  const run = code => win.webContents.executeJavaScript(code);
  await win.loadURL(origin);
  await run(`
    window.bridge = window.electronAPI.browser;
    window.states = {};
    window.events = [];
    window.bridge.onEvent(e => {
      if (e.type === 'state') states[e.tabId] = e.page;
      else events.push(e);
    });
    true
  `);
  const children = () => win.contentView.children;
  const target = tabId => ({ sessionId: tabId === 'three' ? 'b' : 'a', tabId });
  const send = (id, type, payload = {}) => run('bridge.send(' + JSON.stringify(target(id)) + ',' +
    JSON.stringify({ type, ...payload }) + ')');
  const bounds = { x: 280, y: 88, width: 560, height: 420 };
  const open = async (id, directory) => {
    await send(id, 'mount', { directory, initialUrl: site });
    await send(id, 'bounds', { bounds });
    await until('load ' + id, () => run('states.' + id + '?.title === "Home" && !states.' + id + '.loading'));
  };
  const first = (type, payload) => send('one', type, payload);
  const state = () => run('states.one');
  await first('mount', { directory: '/alpha' });
  await until('blank mount', state);
  assert.equal(children().length, 0);
  await first('navigate', { url: origin + '/api' });
  await until('blocked app URL', async () => (await state()).error === 'blocked');
  assert.equal(children().length, 0);
  await first('bounds', { bounds });
  await first('navigate', { url: site });
  await until('direct navigation', async () => (await state()).title === 'Home');
  const view = children()[0];
  const wc = view.webContents;
  assert.equal(view.getVisible(), true);
  assert.deepEqual(view.getBounds(), bounds);
  assert.equal(wc.isAudioMuted(), true);
  assert.equal(await wc.executeJavaScript('typeof window.electronAPI + "/" + typeof require'), 'undefined/undefined');
  // Use a user gesture. Chromium can skip script-only history entries on Back.
  await wc.executeJavaScript('localStorage.test = "shared"; document.querySelector("a").click()', true);
  await until('follow link', async () => (await state()).canGoBack && (await state()).title === 'Second');
  await first('back');
  await until('back', async () => (await state()).canGoForward);
  await first('forward');
  await until('forward', async () => (await state()).title === 'Second');
  await wc.executeJavaScript('history.pushState({}, "", "/#chapter"); window.open("/popup"); true', true);
  await until('window.open request', () => run('events.length === 1'));
  await wc.executeJavaScript('const link = document.querySelector("a"); link.target = "_blank"; link.click()', true);
  await until('target=_blank request', () => run('events.length === 2'));
  await wc.executeJavaScript('window.open(' + JSON.stringify(origin + '/private') + '); true', true);
  await until('protected URL blocked', () => run('events.length === 3'));
  assert.deepEqual(await run('events'), [
    { ...target('one'), type: 'openTab', url: site + '/popup' },
    { ...target('one'), type: 'openTab', url: site + '/two' },
    { ...target('one'), type: 'blocked' },
  ]);
  assert.equal((await state()).url, site + '/#chapter');
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  await first('zoomIn');
  await first('mute');
  await until('toolbar actions', () => !wc.isAudioMuted() && Math.abs(wc.getZoomFactor() - 1.1) < 0.001);
  assert.match(await run('bridge.capture(' + JSON.stringify(target('one')) + ')'), /^data:image\/jpeg;base64,/);
  await wc.executeJavaScript('document.querySelector("input").value = "draft"');
  await first('hide');
  await until('hidden guest muted', () => !view.getVisible() && wc.isAudioMuted());
  await open('two', '/alpha');
  assert.equal(await children()[1].webContents.executeJavaScript('localStorage.test'), 'shared');
  await open('three', '/beta');
  assert.equal(await children()[2].webContents.executeJavaScript('localStorage.test'), undefined);
  await open('four', '/alpha');
  await open('five', '/alpha');
  assert.equal(children().length, 5);
  assert.equal(children().filter(child => child.getVisible()).length, 1);
  assert.equal(children()[4].getVisible(), true);
  await send('two', 'close');
  await until('close a background tab', () => children().length === 4);
  await first('mount', { directory: '/alpha', initialUrl: site });
  await first('bounds', { bounds: { ...bounds, width: 320 } });
  await until('restore', () => view.getVisible() && !wc.isAudioMuted());
  assert.equal(view.getBounds().width, 320);
  assert.equal(await wc.executeJavaScript('document.querySelector("input").value'), 'draft');
  await first('navigate', { url: site + '/slow' });
  await until('loading', async () => (await state()).loading);
  assert.equal((await state()).url, site + '/#chapter', 'show the committed address while the old page is visible');
  await first('stop');
  await until('stop', async () => !(await state()).loading);
  const stopped = await state();
  assert.equal(stopped.url, site + '/#chapter');
  assert.equal(stopped.title, 'Second');
  await first('navigate', { url: site + '/fail' });
  await until('error', async () => (await state()).error === 'load');
  const failed = await state();
  assert.equal(failed.url, site + '/fail');
  assert.equal(failed.title, '');
  assert.equal(view.getVisible(), false);
  await first('navigate', { url: site });
  await until('recover', async () => (await state()).title === 'Home' && view.getVisible());
  await run('bridge.clearSession("a")');
  await until('session deletion', () => children().length === 1 && wc.isDestroyed());
  browser.reset();
  assert.equal(children().length, 0);
  await open('one', '/alpha');
  assert.equal(await children()[0].webContents.executeJavaScript('localStorage.test'), undefined);
  const previous = children()[0].webContents;
  await first('mount', { directory: '/beta', initialUrl: site + '/two' });
  await until('project switched', async () => previous.isDestroyed() && (await state()).url === '');
  assert.equal(children().length, 0);
  await first('bounds', { bounds });
  await first('navigate', { url: site + '/redirect' });
  await until('blocked redirect on first navigation', async () => (await state()).error === 'load');
  assert.equal(children()[0].getVisible(), false);
  await first('navigate', { url: site });
  await until('redirect recovery', async () => (await state()).title === 'Home');
  const last = children()[0].webContents;
  win.destroy();
  await until('destroyed with window', () => last.isDestroyed());
  host.close();
  guest.close();
  console.log('PASS Electron ' + process.versions.electron + ' workspace browser lifecycle, navigation and isolation');
}
app.on('window-all-closed', () => {});
app.whenReady().then(test).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
