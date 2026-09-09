import assert from 'node:assert/strict';
import { mkdtemp, writeFile, access, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { EventEmitter, once } from 'node:events';
import { chromium } from 'playwright';
import { WebSocket } from 'ws';
import { runPackagedChatAcceptance } from './fixtures/packaged-chat-acceptance.mjs';

const appPath = process.argv[2];
assert.ok(appPath && path.isAbsolute(appPath) && appPath.endsWith('.app'),
  'Usage: node scripts/smoke-packaged-native.mjs /absolute/path/Zerone.app');
const executable = path.join(appPath, 'Contents/MacOS/Zerone');
await access(executable);
const profile = await realpath(await mkdtemp(path.join(tmpdir(), 'zerone-native-acceptance-')));
await writeFile(path.join(profile, 'acceptance-profile'), 'isolated-native-acceptance');
const bootstrap = path.resolve('scripts/fixtures/electron-isolated-profile.cjs');
const stress = process.argv.includes('--stress');
const chat = stress || process.argv.includes('--chat');
// --require is parsed only by the default app. Pause before packaged application code instead.
const child = spawn(executable, ['--inspect-brk=0', '--remote-debugging-port=0', '--user-data-dir=' + path.join(profile, 'userData')], {
  env: { PATH: process.env.PATH, TMPDIR: tmpdir(), LANG: 'en_US.UTF-8', ZERONE_ACCEPTANCE_PROFILE: profile,
    ZERONE_ACCEPTANCE_CHAT: chat ? '1' : '0', ZERONE_ACCEPTANCE_ACCELERATION: process.argv.includes('--hardware-acceleration') ? '1' : '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const closed = once(child, 'close');
let output = '', inspector, browser, nextId = 0;
for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output = (output + bytes.toString()).slice(-32000); });
async function endpoint(prefix) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline && child.exitCode === null) {
    const line = output.split('\n').find(line => line.startsWith(prefix));
    if (line) return line.slice(prefix.length).trim();
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Native endpoint unavailable: ' + prefix + '\n' + output);
}
const pending = new Map(), events = new EventEmitter();
function send(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Inspector timeout: ' + method)); }, 10000);
    pending.set(id, { resolve, reject, timer });
    inspector.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const response = await send('Runtime.evaluate', { expression, includeCommandLineAPI: true, returnByValue: true, awaitPromise: true });
  assert.equal(response.exceptionDetails, undefined, JSON.stringify(response.exceptionDetails));
  return response.result.value;
}
try {
  inspector = new WebSocket(await endpoint('Debugger listening on '));
  inspector.on('message', bytes => {
    const message = JSON.parse(bytes.toString()), request = pending.get(message.id);
    if (request) {
      pending.delete(message.id); clearTimeout(request.timer);
      if (message.error) request.reject(new Error(JSON.stringify(message.error))); else request.resolve(message.result);
    } else if (message.method) events.emit(message.method, message.params);
  });
  await once(inspector, 'open'); await send('Debugger.enable');
  const paused = once(events, 'Debugger.paused', { signal: AbortSignal.timeout(10000) });
  await send('Runtime.runIfWaitingForDebugger');
  const [pause] = await paused;
  assert.ok(pause.callFrames[0], 'Application must pause before its first statement');
  assert.ok(pause.callFrames[0].location.lineNumber < 3, 'Bootstrap must precede main imports');
  const injected = await send('Debugger.evaluateOnCallFrame', { callFrameId: pause.callFrames[0].callFrameId,
    expression: 'require(' + JSON.stringify(bootstrap) + ')', returnByValue: true });
  assert.equal(injected.exceptionDetails, undefined, JSON.stringify(injected.exceptionDetails));
  await send('Debugger.resume');
  browser = await chromium.connectOverCDP(await endpoint('DevTools listening on '));
  const context = browser.contexts()[0], page = context.pages()[0] || await context.waitForEvent('page');
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:/, { timeout: 30000 });
  await page.waitForFunction(() => !!window.electronAPI?.power);
  const identity = await evaluate("(() => { const {app} = require('electron'); return { packaged: app.isPackaged, userData: app.getPath('userData'), version: app.getVersion() }; })()");
  assert.equal(identity.packaged, true); assert.equal(identity.userData, path.join(profile, 'userData'));
  await access(path.join(profile, '.zerone', 'zerone.db'));
  const powerState = () => evaluate("({ active: [...globalThis.__nativeAcceptancePower.ids].filter(id => require('electron').powerSaveBlocker.isStarted(id)), history: globalThis.__nativeAcceptancePower.history })");
  const checkpoints = [];
  async function setKeepalive(enabled) {
    await page.evaluate(async enabled => {
      const response = await fetch('/api/settings/app', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { app_activity_keepalive: String(enabled) } }) });
      if (!response.ok) throw new Error('Cannot persist keepalive setting');
      await window.electronAPI.power.setApplicationActivityKeepalive(enabled);
    }, enabled);
    const persisted = await page.evaluate(async () => (await (await fetch('/api/settings/app')).json()).settings.app_activity_keepalive);
    assert.equal(persisted, String(enabled));
  }
  async function check(label, expected) {
    const state = await powerState();
    assert.equal(state.active.length, expected, label + ': ' + JSON.stringify(state));
    let assertions = [];
    for (let attempt = 0; attempt < 20; attempt++) {
      const { stdout } = await promisify(execFile)('/usr/bin/pmset', ['-g', 'assertions']);
      assertions = stdout.split('\n').filter(line => line.includes('pid ' + child.pid + '('));
      if (Boolean(assertions.length) === Boolean(expected)) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(Boolean(assertions.length), Boolean(expected), label + ': native macOS assertion mismatch');
    checkpoints.push({ label, activeBlockers: state.active.length, macOSAssertions: assertions });
  }
  await check('default', 0);
  await setKeepalive(true);
  await check('keepalive enabled', 1);
  for (const id of ['a', 'b', 'c', 'd']) await page.evaluate(id => window.electronAPI.stream.powerBlockerStart(id), id);
  await page.evaluate(() => window.electronAPI.stream.powerBlockerStart('a'));
  await check('four concurrent sessions', 2);
  await evaluate("require('electron').BrowserWindow.getAllWindows()[0].hide()");
  await page.evaluate(() => window.electronAPI.stream.powerBlockerStop('a'));
  await check('hidden with three sessions', 2);
  await setKeepalive(false);
  await check('keepalive disabled while streaming', 1);
  for (const id of ['b', 'c', 'd']) await page.evaluate(id => window.electronAPI.stream.powerBlockerStop(id), id);
  await check('all sessions ended', 0);
  await page.evaluate(() => window.electronAPI.stream.powerBlockerStop('a'));
  await check('duplicate end remains idle', 0);
  await evaluate("require('electron').BrowserWindow.getAllWindows()[0].show()");
  const chatReport = chat ? await runPackagedChatAcceptance(page, evaluate, profile, stress) : undefined;
  if (chat) await check('chat reconciled and idle', 0);
  const report = { appPath, profile, identity, checkpoints, nativePower: await powerState(), chat: chatReport,
    scope: 'Signed artifact unchanged. Test-only process bootstrap isolates directories and suppresses OS registrations. Chat mode mocks login/cloud sync and SDK input only; real UI/routes/collector/SQLite/WebSockets. Native blocker policy and chat correctness, not OS-selected sleep duration or full-app CPU/thermal acceptance.' };
  await writeFile(path.join(profile, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) { console.error(output); throw error; }
finally {
  if (inspector?.readyState === WebSocket.OPEN) await evaluate("require('electron').app.quit()").catch(() => {});
  inspector?.terminate(); await browser?.close().catch(() => {});
  for (const request of pending.values()) clearTimeout(request.timer);
  if (child.exitCode === null) child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), 5000); force.unref();
  await closed; clearTimeout(force);
  await writeFile(path.join(profile, 'main.log'), output);
}
