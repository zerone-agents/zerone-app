import assert from 'node:assert/strict';
import path from 'node:path';
import { runPackagedStressAcceptance } from './packaged-stress-acceptance.mjs';

export async function runPackagedChatAcceptance(page, evaluate, profile, stress = false) {
  // Force the status fallback to arrive after the live replay: it must not erase it.
  await page.route('**/stream-status', async route => {
    const response = await route.fetch();
    await new Promise(resolve => setTimeout(resolve, 300));
    await route.fulfill({ response });
  });
  const frames = [];
  const wireStats = { dataFrames: 0, dataBytes: 0, maxDataFrameBytes: 0 };
  function record(direction, frame) {
    const payload = String(frame.payload);
    const value = JSON.parse(payload);
    if (direction === 'received' && ['stream.delta-batch', 'stream.snapshot-chunk'].includes(value.type)) {
      wireStats.dataFrames++; wireStats.dataBytes += Buffer.byteLength(payload);
      wireStats.maxDataFrameBytes = Math.max(wireStats.maxDataFrameBytes, Buffer.byteLength(payload));
    }
    frames.push({ direction, payload: payload.slice(0, 2000), bytes: Buffer.byteLength(payload),
      type: value.type, sessionId: value.sessionId, generationId: value.generationId, at: performance.now() });
    if (frames.length > 2000) frames.shift();
  }
  page.on('websocket', socket => {
    socket.on('framesent', frame => record('sent', frame));
    socket.on('framereceived', frame => record('received', frame));
  });
  await evaluate("require('electron').BrowserWindow.getAllWindows()[0].showInactive()");
  const base = new URL(page.url()).origin;
  async function post(route, body) {
    const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
    assert.ok(response.ok, route + ': ' + await response.clone().text());
    return response.json();
  }
  // Local authentication fixture: no user credentials or remote account is involved.
  await evaluate(`(() => {
    const {ipcMain, BrowserWindow} = require('electron');
    const user = { id: 'fixture', username: 'fixture', email: '', display_name: 'Fixture', tenant_id: 'fixture', org_id: 'fixture', roles: [], permissions: [] };
    for (const [name, value] of Object.entries({ 'auth:get-state': {status: 'authenticated', user},
      'auth:get-login-presentation': {kind: 'password', deploymentName: 'Native acceptance'}, 'auth:get-user-info': user,
      'agents:fetch': {ok: true, status: 200, data: {success: true, data: []}}, 'sync:start': {success: true}, 'sync:now': {success: true} })) {
      ipcMain.removeHandler(name); ipcMain.handle(name, () => value);
    }
    for (const window of BrowserWindow.getAllWindows()) {
      const send = window.webContents.send.bind(window.webContents);
      window.webContents.send = (channel, ...args) => send(channel, ...(channel === 'auth:state-changed' ? [{status: 'authenticated', user}] : args));
    }
  })()`);
  const ids = [];
  for (const suffix of ['A', 'B', 'C', 'D']) {
    const { session } = await post('/api/chat/sessions', { title: 'Native acceptance ' + suffix, working_directory: profile });
    ids.push(session.id);
  }
  const historical = [];
  for (let index = 0; index < 100; index++) {
    const { message } = await post('/api/chat/messages', { session_id: ids[0], role: index % 2 ? 'assistant' : 'user',
      content: 'Native history ' + index + '\n\n' + 'Complete historical content. '.repeat(60) });
    historical.push(message.id);
  }
  await page.goto(base + '/chat/' + ids[0]);
  await page.locator('#msg-' + historical.at(-1)).waitFor({ timeout: 10000 }).catch(async error => {
    console.error('Chat fixture page:', page.url(), await page.locator('body').innerText().catch(() => 'closed'));
    await page.screenshot({ path: path.join(profile, 'full-chat-failure.png'), timeout: 2000 }).catch(() => {});
    throw error;
  });
  const mounted = await page.locator('[data-message-window="mounted"]').count();
  assert.ok(mounted < 40, 'History must remain windowed: ' + mounted);
  await page.screenshot({ path: path.join(profile, 'full-chat-history.png') });
  for (const sessionId of ids) await post('/api/chat', { session_id: sessionId, content: 'Run controlled stream fixture' });
  assert.deepEqual(await evaluate('globalThis.__nativeAcceptanceStreams'), ids, 'All SDK sources must be replaced by the controlled fixture');
  async function deliver(sessionId, event) {
    await evaluate('globalThis.__nativeAcceptanceServer.postMessage(' + JSON.stringify({ type: 'acceptance-stream', sessionId, event }) + ')');
  }
  for (let round = 0; round < 10; round++) for (const [index, sessionId] of ids.entries()) {
    await deliver(sessionId, { type: 'text', data: 'Native session ' + index + ' round ' + round + '\n' });
  }
  await page.getByText('Native session 0 round 9', { exact: false }).waitFor({ timeout: 10000 }).catch(async error => {
    console.error('Streaming fixture page:', await page.locator('body').innerText());
    console.error('Streaming fixture frames:', JSON.stringify(frames.slice(-30)));
    await page.screenshot({ path: path.join(profile, 'full-chat-stream-failure.png'), timeout: 2000 }).catch(() => {});
    throw error;
  });
  await page.screenshot({ path: path.join(profile, 'full-chat-streaming.png') });
  const switches = [];
  for (const index of [1, 2, 3, 0, 1, 2, 3, 0]) {
    const started = performance.now();
    await page.locator(`a[href="/chat/${ids[index]}"]`).click();
    await page.getByText('Native session ' + index + ' round 9', { exact: false }).waitFor({ timeout: 10000 }).catch(async error => {
      console.error('Switch failure:', index, page.url(), await page.locator('body').innerText());
      console.error('Switch frames:', JSON.stringify(frames.slice(-30)));
      await page.screenshot({ path: path.join(profile, 'full-chat-switch-failure.png'), timeout: 2000 }).catch(() => {});
      throw error;
    });
    switches.push({ sessionIndex: index, elapsedMs: performance.now() - started });
    await page.waitForTimeout(400);
    assert.ok((await page.locator('body').innerText()).includes('Native session ' + index + ' round 9'),
      'A delayed status response must not erase applied content');
  }
  for (const sessionId of ids) await deliver(sessionId, { type: 'done', data: '' });
  const reconciled = new Set();
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && reconciled.size < ids.length) {
    for (const frame of frames) {
      if (frame.direction !== 'received') continue;
      try {
        const value = JSON.parse(frame.payload);
        if (value.type === 'stream.reconciled-ack') reconciled.add(value.sessionId);
      } catch { /* Large diagnostic frames may be truncated. */ }
    }
    if (reconciled.size < ids.length) await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.deepEqual([...reconciled].sort(), [...ids].sort(), 'All generations must complete durable reconciliation');
  await page.getByText('Native session 0 round 9', { exact: false }).waitFor({ timeout: 10000 });
  await page.screenshot({ path: path.join(profile, 'full-chat-reconciled.png') });
  const stressReport = stress ? await runPackagedStressAcceptance({ page, evaluate, profile, ids, post, deliver, frames, wireStats }) : undefined;
  return { sessions: ids, historyRows: historical.length, mountedHistoryRows: mounted, streamedRounds: 10,
    switches, switchTimingScope: 'Driver click-to-visible elapsed time, including automation overhead; not a cached-paint benchmark',
    reconciledSessions: [...reconciled], stress: stressReport };
}
