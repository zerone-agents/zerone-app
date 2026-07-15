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

  it('forwards snapshot and events from registry to websocket', async () => {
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
    const snapshotEvent = sent.find(s => s.includes('"type":"snapshot"'));
    const textEvent = sent.find(s => s.includes('"type":"event"') && s.includes('"type":"text"'));

    assert.ok(snapshotEvent, 'expected snapshot event');
    assert.ok(textEvent, 'expected text event');

    cleanupClient(ws);
    await reader.cancel().catch(() => {});
  });
});
