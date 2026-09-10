import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, access } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';

// Test the actual packaged standalone server without launching the main process,
// which currently hardcodes the user's ~/.zerone directory. Never touch that data.
const appPath = process.argv[2];
assert.ok(appPath?.endsWith('.app'), 'Usage: node scripts/smoke-packaged-stream.mjs /absolute/path/Zerone.app');
assert.ok(path.isAbsolute(appPath));
const executable = path.join(appPath, 'Contents/MacOS/Zerone');
const standalone = path.join(appPath, 'Contents/Resources/standalone');
await access(executable); await access(path.join(standalone, 'server.js'));
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'zerone-packaged-stream-data-'));
async function freePort() {
  const listener = net.createServer(); listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve)); return port;
}
const port = await freePort();
let wsPort = await freePort();
while (wsPort === port) wsPort = await freePort();
const child = spawn(executable, [path.join(standalone, 'server.js')], {
  cwd: standalone,
  env: { PATH: process.env.PATH, LANG: 'en_US.UTF-8', ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'production',
    PORT: String(port), HOSTNAME: '127.0.0.1', ZERONE_WS_PORT: String(wsPort), ZERONE_DATA_DIR: dataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const closed = once(child, 'close');
let output = '';
for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output = (output + bytes.toString()).slice(-12000); });
const sockets = [];
async function request(route, init) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, { ...init, signal: AbortSignal.timeout(3000) });
  assert.equal(response.status, 200, `${route}: ${await response.clone().text()}`);
  return response.json();
}
try {
  const deadline = Date.now() + 30000;
  while (true) {
    try { await request('/api/settings/app'); break; }
    catch (error) {
      if (child.exitCode !== null || Date.now() > deadline) throw new Error(`${error.message}\n${output}`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  for (const enabled of ['true', 'false']) {
    await request('/api/settings/app', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { app_activity_keepalive: enabled } }) });
    assert.equal((await request('/api/settings/app')).settings.app_activity_keepalive, enabled);
  }
  for (let index = 0; index < 2; index++) {
    const socket = new WebSocket(`ws://127.0.0.1:${wsPort}`); sockets.push(socket);
    await once(socket, 'open');
    const pong = once(socket, 'pong', { signal: AbortSignal.timeout(3000) });
    socket.ping('packaged-smoke');
    const [bytes] = await pong;
    assert.equal(bytes.toString(), 'packaged-smoke');
    const reply = once(socket, 'message', { signal: AbortSignal.timeout(3000) });
    socket.send(JSON.stringify(index === 0
      ? { type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: ['packaged-fixture'] }
      : { type: 'stream.data-subscribe', protocolVersion: 2, sessionId: 'packaged-fixture', generationId: 'absent-generation',
        subscriptionEpoch: 'packaged-epoch', sinceSeq: 0, mode: 'foreground' }));
    const [frame] = await reply;
    const payload = JSON.parse(frame.toString());
    assert.equal(payload.type, index === 0 ? 'stream.generation-inventory' : 'stream.resync-required');
    assert.equal(payload.sessionId, 'packaged-fixture');
    if (index === 0) {
      assert.equal(payload.activeGeneration, null);
      assert.deepEqual(payload.unreconciledGenerations, []);
    } else assert.equal(payload.subscriptionEpoch, 'packaged-epoch');
  }
  console.log(JSON.stringify({ packagedApp: appPath, dataDir, settingsRoundTrip: ['true', 'false'], independentSockets: sockets.length,
    scope: 'packaged standalone SQLite/settings/WebSocket smoke; does not verify main-process App Nap behavior' }, null, 2));
} finally {
  for (const socket of sockets) socket.terminate();
  child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), 5000); force.unref();
  await closed; clearTimeout(force);
}
