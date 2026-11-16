/* eslint-disable @typescript-eslint/no-require-imports -- Electron loads this isolated test as CommonJS. */
// Real Electron requests to the standalone server; authentication is simulated.
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, session } = require('electron');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
const fixture = JSON.parse(process.env.ZERONE_PREVIEW_ELECTRON_FIXTURE || '{}');
if (!fixture.secret || !fixture.session || !fixture.file || !fixture.targetPort || !Number.isSafeInteger(fixture.payloadBytes)) throw new Error('Missing isolated fixture');
delete process.env.ZERONE_PREVIEW_ELECTRON_FIXTURE;
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-electron-standalone-'));
app.setPath('userData', temporary);
app.setPath('sessionData', temporary);
app.commandLine.appendSwitch('disk-cache-dir', path.join(temporary, 'cache'));
const bundle = esbuild.buildSync({ entryPoints: [path.join(root, 'electron/preview-request-interceptor.ts')], bundle: true, platform: 'node', format: 'cjs', write: false, external: ['electron'] });
const loaded = new Module(path.join(root, 'scripts', 'preview-test-bundle.cjs'), module);
loaded.filename = path.join(root, 'scripts', 'preview-test-bundle.cjs');
loaded.paths = module.paths;
loaded._compile(bundle.outputFiles[0].text, loaded.filename);
const { installPreviewRequestInterceptor } = loaded.exports;

async function run() {
  await app.whenReady();
  let window;
  installPreviewRequestInterceptor(session.defaultSession.webRequest, {
    port: () => fixture.targetPort,
    authenticated: () => true,
    trustedWindowIds: () => window ? [window.webContents.id] : [],
    credential: fixture.secret,
  });
  window = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false,
    preload: path.join(root, 'scripts/test-preview-electron-preload.cjs'),
  } });
  const done = new Promise((resolve, reject) => {
    ipcMain.once('preview-test-result', (event, result) => {
      if (event.sender.id !== window.webContents.id) return reject(new Error('Unexpected test sender'));
      if (result === 'ok') resolve(); else reject(new Error(`Standalone Electron request failed: ${result}`));
    });
  });
  const query = new URLSearchParams({ session: fixture.session, path: fixture.file, testBytes: String(fixture.payloadBytes) });
  await window.loadURL(`http://127.0.0.1:${fixture.targetPort}/preview?${query}`);
  let timer;
  try { await Promise.race([done, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Electron standalone test timed out')), 20000); })]); }
  finally { clearTimeout(timer); }
  console.log(`Electron signed ${fixture.payloadBytes} byte save and stale-version rejection passed (authentication simulated)`);
}
function finish(code) {
  try { fs.rmSync(temporary, { recursive: true, force: true }); } catch {}
  app.exit(code);
}
run().then(() => finish(0), error => { console.error(error); finish(1); });
