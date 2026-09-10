import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { StreamRegistry } from '../../lib/stream-registry';
import { StreamSyncServer } from '../../lib/live-stream/sync-server';
import { LiveStreamSync } from '../../lib/live-stream/sync-client';
import { ControlDelivery } from '../../lib/live-stream/control-delivery';
import { FOUR_SESSION_IDS } from '../fixtures/four-session-stream';
import type { AgentRuntimeEvent } from '../../types';

async function until(predicate: () => boolean, timeout = 3000): Promise<void> {
  const deadline = performance.now() + timeout;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, 'Timed out waiting for transport convergence');
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}

/** Real localhost TCP, not a mocked send callback. Browser/packaged CPU gates are separate. */
test('independent WebSockets deliver control while data is paused and foreground replay meets p95', { timeout: 15000 }, async t => {
  const registry = new StreamRegistry();
  const upstream = new Map<string, ReadableStreamDefaultController<AgentRuntimeEvent>>();
  const streams = FOUR_SESSION_IDS.map(sessionId => registry.register(sessionId,
    () => new ReadableStream<AgentRuntimeEvent>({ start(controller) { upstream.set(sessionId, controller); } }), { sdkSessionId: '' }));
  const drains = streams.map(async stream => {
    const reader = stream.collectorStream.getReader();
    while (!(await reader.read()).done) { /* Consume the real tee collector branch. */ }
  });
  const identities = FOUR_SESSION_IDS.map((sessionId, index) => ({ sessionId, generationId: streams[index].generation.generationId }));
  const failures: string[] = [];
  const sockets: WebSocket[] = [];
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  let dataServer: StreamSyncServer | undefined;
  let controlServer: ControlDelivery | undefined;
  let maxFrameBytes = 0, maxBufferedBytes = 0, acceptedFrames = 0, acknowledgements = 0, notifications = 0;
  server.on('connection', (socket, request) => {
    sockets.push(socket);
    socket.on('error', error => failures.push(error.message));
    if (request.url === '/control') {
      controlServer = new ControlDelivery(socket, () => failures.push('control delivery failed'));
      socket.on('message', bytes => {
        if (controlServer!.acknowledge(JSON.parse(bytes.toString()))) acknowledgements++;
      });
    } else {
      dataServer = new StreamSyncServer(registry, {
        get readyState() { return socket.readyState; },
        get bufferedAmount() { return socket.bufferedAmount; },
        send(data, callback) {
          maxFrameBytes = Math.max(maxFrameBytes, Buffer.byteLength(data));
          socket.send(data, callback);
          maxBufferedBytes = Math.max(maxBufferedBytes, socket.bufferedAmount);
        },
      }, () => failures.push('data delivery failed'));
      socket.on('message', bytes => { dataServer!.handle(JSON.parse(bytes.toString())); });
    }
  });
  await once(server, 'listening');
  const address = server.address() as { port: number };
  const data = new WebSocket(`ws://127.0.0.1:${address.port}/data`);
  const control = new WebSocket(`ws://127.0.0.1:${address.port}/control`);
  const sync = new LiveStreamSync({
    sendControl: message => control.send(JSON.stringify(message)), sendData: message => data.send(JSON.stringify(message)),
    onView() {}, onSummary() {}, onNotification() { notifications++; }, reconcile: async proof => proof,
    onProtocolError: reason => failures.push(reason),
  });
  t.after(async () => {
    sync.dispose(); dataServer?.dispose(); controlServer?.dispose();
    data.terminate(); control.terminate(); for (const socket of sockets) socket.terminate();
    for (const controller of upstream.values()) controller.close();
    await Promise.all(drains); registry.dispose();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  data.on('message', bytes => { if (!sync.acceptData(JSON.parse(bytes.toString()))) failures.push('rejected data'); acceptedFrames++; });
  control.on('message', bytes => { if (!sync.acceptControl(JSON.parse(bytes.toString()))) failures.push('rejected control'); });
  await Promise.all([once(data, 'open'), once(control, 'open')]);
  sync.setSessions(FOUR_SESSION_IDS); sync.setForeground(FOUR_SESSION_IDS[0]); sync.controlOpened(); sync.dataOpened();
  for (const identity of identities) controlServer!.send({ type: 'stream.generation-inventory', sessionId: identity.sessionId,
    inventoryRevision: 1, activeGeneration: { generationId: identity.generationId, startedAt: 1, state: 'running', headSeq: null, persistedProof: null },
    unreconciledGenerations: [] });
  await until(() => identities.every(identity => !!sync.getDocument(identity)));
  for (const sessionId of FOUR_SESSION_IDS) upstream.get(sessionId)!.enqueue({ type: 'text', data: 'initial checkpoint\n' });
  await until(() => identities.every(identity => sync.getDocument(identity)!.appliedSeq === 1));

  // Stop consuming one TCP connection. The other must still deliver and ACK a critical signal.
  data.pause();
  const background = identities[3];
  upstream.get(background.sessionId)!.enqueue({ type: 'tool_use', data: JSON.stringify({ id: 'large', name: 'Bash', input: {} }) });
  upstream.get(background.sessionId)!.enqueue({ type: 'tool_output', data: 'x'.repeat(10 * 1024 * 1024) });
  await until(() => registry.getSequence(background.sessionId) > 1000);
  sync.setForeground(background.sessionId);
  await until(() => maxBufferedBytes > 0);
  const framesBeforeControl = acceptedFrames;
  const signalAt = performance.now(), emittedAt = Date.now();
  controlServer!.send({ type: 'stream.signal', ...background, eventId: 'permission', eventSeq: registry.getSequence(background.sessionId),
    kind: 'permission', action: 'requested', emittedAt, deliveryDeadlineAt: emittedAt + 250,
    summary: { phase: 'active', pendingPermission: true, pendingQuestions: 0 } });
  await until(() => acknowledgements === 1, 250);
  const controlAckMs = performance.now() - signalAt;
  assert.equal(notifications, 1); assert.equal(acceptedFrames, framesBeforeControl);
  data.resume();

  const latencies: number[] = [];
  for (let round = 0; round < 20; round++) {
    const identity = identities[round % 3];
    sync.setForeground(null);
    const nextSeq = registry.getSequence(identity.sessionId) + 1;
    upstream.get(identity.sessionId)!.enqueue({ type: 'text', data: `catch-up ${round}\n` });
    await until(() => registry.getSequence(identity.sessionId) === nextSeq);
    const start = performance.now();
    sync.setForeground(identity.sessionId);
    await until(() => sync.getDocument(identity)!.appliedSeq === nextSeq);
    latencies.push(performance.now() - start);
  }
  await until(() => sync.getDocument(background)!.appliedSeq === registry.getSequence(background.sessionId));
  assert.equal(sync.getDocument(background)!.view().streamingToolOutput.length, 10 * 1024 * 1024);
  const p95 = [...latencies].sort((a, b) => a - b)[Math.ceil(latencies.length * 0.95) - 1];
  t.diagnostic(JSON.stringify({ controlAckMs, catchupP95Ms: p95, maxFrameBytes, maxBufferedBytes, acceptedFrames }));
  assert.ok(p95 <= 300, `Foreground replay p95 ${p95} ms exceeds 300 ms`);
  assert.ok(maxFrameBytes <= 64 * 1024);
  assert.ok(maxBufferedBytes < 256 * 1024);
  assert.deepEqual(failures, []);
});
