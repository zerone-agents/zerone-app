import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { getStreamRegistry } from '../../lib/stream-registry';
import { registerClient, handleWebSocketMessage, cleanupClient } from '../../lib/ws-server';
import type { WebSocket } from 'ws';
import type { AgentRuntimeEvent } from '../../types';
import type { StreamSignal } from '../../lib/live-stream/protocol';
import { getDb } from '../../lib/db/connection';
import { StreamGenerationStore } from '../../lib/db/stream-generations';

function createMockWebSocket(): WebSocket {
  const sent: string[] = [];
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    send: (data: string, callback?: () => void) => { sent.push(data); callback?.(); },
    on: () => {},
    terminate: () => {},
    close: () => {},
    _sent: sent,
  } as unknown as WebSocket;
  return ws;
}

describe('stream-registry to websocket forwarding', () => {
  beforeEach(() => {
    getStreamRegistry().dispose();
  });

  it('serves bounded v2 data frames from actual registry events while preserving the collector payload', async t => {
    const registry = getStreamRegistry();
    const ws = createMockWebSocket();
    registerClient(ws);
    t.after(() => { cleanupClient(ws); registry.dispose(); });
    const original: AgentRuntimeEvent = { type: 'tool_output', data: '日志😀\n'.repeat(50000) };
    const stream = registry.register('chunked-data', () => new ReadableStream({
      start(controller) { controller.enqueue(original); controller.close(); },
    }), { sdkSessionId: '' });
    const reader = stream.collectorStream.getReader();
    assert.deepEqual((await reader.read()).value, original);
    await stream.generation.terminalObserved;
    handleWebSocketMessage(ws, { type: 'stream.data-subscribe', protocolVersion: 2, sessionId: 'chunked-data',
      generationId: stream.generation.generationId, subscriptionEpoch: 'e', mode: 'foreground', sinceSeq: 0 });
    await new Promise<void>(resolve => setImmediate(resolve));
    const frames = (ws as unknown as { _sent: string[] })._sent;
    assert.ok(frames.length > 1);
    assert.ok(frames.every(frame => Buffer.byteLength(frame) <= 65536));
    const operations = frames.flatMap(frame => JSON.parse(frame).operations);
    const encoded = operations.filter(operation => operation.kind === 'runtime_fragment').map(operation => operation.payload.data).join('');
    const { projectionClock, ...reconstructed } = JSON.parse(encoded);
    assert.deepEqual(reconstructed, original);
    assert.equal(projectionClock.id, `${stream.generation.generationId}:1`);
    assert.ok(Number.isSafeInteger(projectionClock.time));
    assert.equal(operations.at(-1).kind, 'stream_terminal');
    handleWebSocketMessage(ws, { type: 'stream.data-unsubscribe', sessionId: 'chunked-data',
      generationId: stream.generation.generationId, subscriptionEpoch: 'e' });
  });

  it('sends inventory before actionable signals, restores each outstanding question, and ACKs independently of data', async t => {
    const registry = getStreamRegistry();
    const db = getDb();
    db.prepare("INSERT OR IGNORE INTO chat_sessions(id) VALUES ('signal-ws')").run();
    const lifecycle = new StreamGenerationStore(db);
    const ws = createMockWebSocket();
    registerClient(ws);
    t.after(() => { cleanupClient(ws); registry.dispose(); });
    const sent = (ws as unknown as { _sent: string[] })._sent;
    const signals = () => sent.map(item => JSON.parse(item)).filter(item => item.type === 'stream.signal') as StreamSignal[];
    const acknowledge = () => {
      for (const signal of signals()) handleWebSocketMessage(ws, { ...signal, type: 'stream.signal-ack' });
    };
    handleWebSocketMessage(ws, { type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: ['signal-ws'] });
    let controller!: ReadableStreamDefaultController<AgentRuntimeEvent>;
    const { collectorStream, generation } = registry.register('signal-ws', () => new ReadableStream({
      start(value) { controller = value; },
    }), { sdkSessionId: 'sdk-signal', lifecycle });
    const reader = collectorStream.getReader();
    const drain = (async () => { while (!(await reader.read()).done) { /* drain collector branch */ } })();
    t.after(() => { try { controller.close(); } catch { /* already closed */ } return drain; });
    controller.enqueue({ type: 'user_question', data: JSON.stringify({ questionId: 'q1', question: 'one' }) });
    controller.enqueue({ type: 'user_question', data: JSON.stringify({ questionId: 'q2', question: 'two' }) });
    await new Promise<void>(resolve => setImmediate(resolve));
    acknowledge();
    const firstSignals = signals();
    assert.equal(firstSignals.length, 2);
    assert.equal(firstSignals[1].summary.pendingQuestions, 2);
    assert.equal(JSON.parse(sent[1]).activeGeneration.generationId, generation.generationId);
    assert.equal(JSON.parse(sent[2]).type, 'stream.signal');

    handleWebSocketMessage(ws, { type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: ['signal-ws'] });
    assert.deepEqual(signals().slice(-2).map(signal => signal.eventId), firstSignals.map(signal => signal.eventId));
    acknowledge();
    controller.enqueue({ type: 'question_resolved', data: JSON.stringify({ questionId: 'q1' }) });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(signals().at(-1)?.action, 'resolved');
    assert.equal(signals().at(-1)?.summary.pendingQuestions, 1);
    acknowledge();
    assert.deepEqual(registry.getSignals('signal-ws', generation.generationId).map(signal => signal.eventId), [firstSignals[1].eventId]);

    controller.enqueue({ type: 'done', data: '' });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(signals().at(-1)?.action, 'terminal', 'notify before the source closes');
    acknowledge();
    controller.close();
    const terminalSeq = await generation.terminalObserved;
    acknowledge();
    assert.equal(new Set(signals().filter(signal => signal.action === 'terminal').map(signal => signal.eventId)).size, 1);
    assert.equal(signals().at(-1)?.eventSeq, terminalSeq);
    assert.equal(signals().at(-1)?.summary.phase, 'completed');
    assert.equal(registry.getSignals('signal-ws', generation.generationId).length, 1);
  });

  it('ignores removed chat subscriptions without emitting cumulative snapshots', async t => {
    const registry = getStreamRegistry(), ws = createMockWebSocket();
    registerClient(ws);
    t.after(() => { cleanupClient(ws); registry.dispose(); });
    const stream = registry.register('removed-protocol', () => new ReadableStream({
      start(controller) { controller.enqueue({ type: 'text', data: 'hello' }); controller.close(); },
    }), { sdkSessionId: '' });
    const reader = stream.collectorStream.getReader();
    const drain = (async () => { while (!(await reader.read()).done) { /* drain collector */ } })();
    handleWebSocketMessage(ws, { type: 'subscribe', sessionId: 'removed-protocol' });
    await stream.generation.terminalObserved; await drain;
    assert.deepEqual((ws as unknown as { _sent: string[] })._sent, []);
  });

  it('isolates generation subscriptions and unsubscribe on the shared v2 data connection', async t => {
    const registry = getStreamRegistry(), ws = createMockWebSocket();
    registerClient(ws);
    t.after(() => { cleanupClient(ws); registry.dispose(); });
    const controllers: ReadableStreamDefaultController<AgentRuntimeEvent>[] = [];
    const streams = ['a', 'b'].map(sessionId => registry.register(sessionId, () => new ReadableStream({
      start(controller) { controllers.push(controller); },
    }), { sdkSessionId: '' }));
    const drains = streams.map(async stream => {
      const reader = stream.collectorStream.getReader();
      while (!(await reader.read()).done) { /* drain collector */ }
    });
    t.after(async () => { controllers.forEach(controller => controller.close()); await Promise.all(drains); });
    for (const [index, sessionId] of ['a', 'b'].entries()) {
      handleWebSocketMessage(ws, { type: 'stream.data-subscribe', protocolVersion: 2, sessionId,
        generationId: streams[index].generation.generationId, subscriptionEpoch: sessionId, mode: 'foreground', sinceSeq: 0 });
    }
    handleWebSocketMessage(ws, { type: 'stream.data-unsubscribe', sessionId: 'a',
      generationId: streams[0].generation.generationId, subscriptionEpoch: 'a' });
    controllers[0].enqueue({ type: 'text', data: 'ignored' });
    controllers[1].enqueue({ type: 'mode_changed', data: 'plan' });
    await new Promise(resolve => setTimeout(resolve, 100));
    const frames = (ws as unknown as { _sent: string[] })._sent.map(frame => JSON.parse(frame));
    assert.ok(frames.length);
    assert.ok(frames.every(frame => frame.type === 'stream.delta-batch' && frame.sessionId === 'b'
      && frame.generationId === streams[1].generation.generationId && frame.subscriptionEpoch === 'b'));
    assert.equal(frames.flatMap(frame => frame.operations)[0].kind, 'mode_changed');
  });
});
