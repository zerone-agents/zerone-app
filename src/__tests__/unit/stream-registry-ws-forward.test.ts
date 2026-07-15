import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { getStreamRegistry } from '../../lib/stream-registry';
import { registerClient, handleWebSocketMessage, cleanupClient } from '../../lib/ws-server';
import type { WebSocket } from 'ws';

function createMockWebSocket(): WebSocket {
  const sent: string[] = [];
  const ws = {
    readyState: 1,
    send: (data: string) => sent.push(data),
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

  it('forwards throttled snapshots from registry to websocket', async () => {
    const registry = getStreamRegistry();
    const ws = createMockWebSocket();
    registerClient(ws);

    const { collectorStream } = registry.register('session-ws', () => {
      return new ReadableStream<string>({
        start(controller) {
          controller.enqueue('data: {"type":"text","data":"hello"}\n\n');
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
    let controller: ReadableStreamDefaultController<string> | undefined;
    const { collectorStream } = registry.register('session-event-generation', () => new ReadableStream<string>({
      start(streamController) { controller = streamController; },
    }), { sdkSessionId: 'sdk-event-generation' });
    const reader = collectorStream.getReader();

    handleWebSocketMessage(ws, { type: 'subscribe', sessionId: 'session-event-generation' });
    controller?.enqueue('data: {"type":"mode_changed","data":"plan"}\n\n');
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

    let firstController: ReadableStreamDefaultController<string> | undefined;
    let secondController: ReadableStreamDefaultController<string> | undefined;
    const first = registry.register('session-a', () => new ReadableStream<string>({
      start(controller) { firstController = controller; },
    }), { sdkSessionId: 'sdk-a' });
    const second = registry.register('session-b', () => new ReadableStream<string>({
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
    firstController?.enqueue('data: {"type":"text","data":"ignored"}\n\n');
    secondController?.enqueue('data: {"type":"text","data":"visible"}\n\n');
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
