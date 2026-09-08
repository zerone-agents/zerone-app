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
    assert.deepEqual(JSON.parse(encoded), original);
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

  it('forwards throttled snapshots from registry to websocket', async () => {
    const registry = getStreamRegistry();
    const ws = createMockWebSocket();
    registerClient(ws);

    const { collectorStream } = registry.register('session-ws', () => {
      return new ReadableStream<AgentRuntimeEvent>({
        start(controller) {
          controller.enqueue({ type: 'text', data: 'hello' });
          setTimeout(() => controller.close(), 10);
        },
      });
    }, { sdkSessionId: 'sdk-1' });

    // Consume collector so the registry stream can complete
    const reader = collectorStream.getReader();
    reader.read().catch(() => {});

    handleWebSocketMessage(ws, { type: 'subscribe', sessionId: 'session-ws' });

    await new Promise(r => setTimeout(r, 50));

    const sent = (ws as unknown as { _sent: string[] })._sent;
    const snapshotEvents = sent.filter(s => s.includes('"type":"snapshot"'));
    const snapshotEvent = snapshotEvents[0];

    assert.ok(snapshotEvent, 'expected snapshot event');
    assert.ok(snapshotEvent.includes('"sessionId":"session-ws"'), 'expected session id in snapshot');
    const finalEvent = JSON.parse(snapshotEvents.at(-1)!) as {
      snapshot: { phase: string; finalMessageContent: string | null };
    };
    assert.equal(finalEvent.snapshot.phase, 'completed');
    assert.match(finalEvent.snapshot.finalMessageContent ?? '', /hello/);

    cleanupClient(ws);
    await reader.cancel().catch(() => {});
  });

  it('labels forwarded UI events with their runtime generation', async () => {
    const registry = getStreamRegistry();
    const ws = createMockWebSocket();
    registerClient(ws);
    let controller: ReadableStreamDefaultController<AgentRuntimeEvent> | undefined;
    const { collectorStream } = registry.register('session-event-generation', () => new ReadableStream<AgentRuntimeEvent>({
      start(streamController) { controller = streamController; },
    }), { sdkSessionId: 'sdk-event-generation' });
    const reader = collectorStream.getReader();

    handleWebSocketMessage(ws, { type: 'subscribe', sessionId: 'session-event-generation' });
    controller?.enqueue({ type: 'mode_changed', data: 'plan' });
    await new Promise(r => setTimeout(r, 10));

    const sent = (ws as unknown as { _sent: string[] })._sent;
    const event = sent.map(item => JSON.parse(item) as {
      type: string;
      startedAt?: number;
    }).find(item => item.type === 'event');
    assert.equal(event?.startedAt, registry.getSnapshot('session-event-generation')?.startedAt);

    cleanupClient(ws);
    controller?.close();
    await reader.cancel().catch(() => {});
  });

  it('supports multiple session subscriptions and unsubscribe on one connection', async () => {
    const registry = getStreamRegistry();
    const ws = createMockWebSocket();
    registerClient(ws);

    let firstController: ReadableStreamDefaultController<AgentRuntimeEvent> | undefined;
    let secondController: ReadableStreamDefaultController<AgentRuntimeEvent> | undefined;
    const first = registry.register('session-a', () => new ReadableStream<AgentRuntimeEvent>({
      start(controller) { firstController = controller; },
    }), { sdkSessionId: 'sdk-a' });
    const second = registry.register('session-b', () => new ReadableStream<AgentRuntimeEvent>({
      start(controller) { secondController = controller; },
    }), { sdkSessionId: 'sdk-b' });
    const firstCollector = first.collectorStream.getReader();
    const secondCollector = second.collectorStream.getReader();

    handleWebSocketMessage(ws, { type: 'subscribe', sessionId: 'session-a' });
    handleWebSocketMessage(ws, { type: 'subscribe', sessionId: 'session-b' });
    await new Promise(r => setTimeout(r, 10));

    const sent = (ws as unknown as { _sent: string[] })._sent;
    assert.ok(sent.some(s => s.includes('"sessionId":"session-a"')));
    assert.ok(sent.some(s => s.includes('"sessionId":"session-b"')));

    handleWebSocketMessage(ws, { type: 'unsubscribe', sessionId: 'session-a' });
    const sentBeforeUpdate = sent.length;
    firstController?.enqueue({ type: 'text', data: 'ignored' });
    secondController?.enqueue({ type: 'text', data: 'visible' });
    await new Promise(r => setTimeout(r, 120));

    const newMessages = sent.slice(sentBeforeUpdate);
    assert.ok(!newMessages.some(s => s.includes('"sessionId":"session-a"')));
    assert.ok(newMessages.some(s => s.includes('"sessionId":"session-b"')));

    cleanupClient(ws);
    firstController?.close();
    secondController?.close();
    await firstCollector.cancel().catch(() => {});
    await secondCollector.cancel().catch(() => {});
  });
});
