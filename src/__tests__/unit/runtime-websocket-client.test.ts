import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import * as client from '../../lib/runtime-websocket-client';
import { disposeLiveRuntime, subscribeLiveSession } from '../../lib/live-stream/browser-runtime';

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeSocket.instances.push(this); }
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  open(): void { this.readyState = 1; this.onopen?.(); }
  receive(data: object): void { this.onmessage?.({ data: JSON.stringify(data) }); }
  close(): void { this.readyState = 3; this.onclose?.({ code: 1006, reason: 'closed' }); }
}
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
const cleanups: Array<() => void> = [];
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
const params = { kind: 'file' as const, path: '/tmp/example.txt', baseDir: '/tmp' };

describe('resource WebSocket connection', () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { port: '3000' } } });
    Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: FakeSocket });
  });
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    disposeLiveRuntime();
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (originalSocket) Object.defineProperty(globalThis, 'WebSocket', originalSocket); else Reflect.deleteProperty(globalThis, 'WebSocket');
  });

  it('shares cron/filesystem resources but keeps them separate from both chat transports', async () => {
    cleanups.push(client.subscribeCronRuntime(() => {}), client.subscribeFilesystemRuntime('watch', params, () => {}));
    await flush();
    assert.equal(FakeSocket.instances.length, 1);
    const resource = FakeSocket.instances[0]; resource.open();
    assert.deepEqual(resource.sent.map(message => message.type), ['subscribe', 'resource.subscribe']);
    cleanups.push(subscribeLiveSession('s', () => {}));
    await flush();
    assert.equal(FakeSocket.instances.length, 3);
    FakeSocket.instances[1].open(); FakeSocket.instances[2].open();
    assert.equal(FakeSocket.instances[1].sent[0].type, 'stream.control-subscribe');
    assert.equal(resource.sent.some(message => 'sessionId' in message), false);
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'connected');
  });

  it('restores resources after reconnect and ignores stale socket events', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const received: string[] = [];
    cleanups.push(client.subscribeFilesystemRuntime('watch', params, event => received.push(event.type)));
    await flush();
    const first = FakeSocket.instances[0]; first.open();
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'connected');
    first.receive({ type: 'resource.event', subscriptionId: 'watch', event: 'changed' });
    first.close();
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'reconnecting');
    t.mock.timers.tick(0); await flush();
    const replacement = FakeSocket.instances[1]; replacement.open();
    assert.equal(replacement.sent[0].subscriptionId, 'watch');
    first.receive({ type: 'resource.event', subscriptionId: 'watch', event: 'changed' });
    assert.deepEqual(received, ['resource.event']);
  });

  it('closes an idle resource connection and cancels its heartbeat/reconnect timers', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const stop = client.subscribeCronRuntime(() => {}); cleanups.push(stop);
    await flush();
    const socket = FakeSocket.instances[0]; socket.open(); stop();
    assert.equal(socket.readyState, 3);
    t.mock.timers.tick(60000); await flush();
    assert.equal(FakeSocket.instances.length, 1);
  });

  it('does not open a resource socket after cancellation during port discovery', async () => {
    let resolve!: (port: number) => void;
    const port = new Promise<number>(done => { resolve = done; });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { electronAPI: { env: { getWebSocketPort: () => port } } } });
    const stop = client.subscribeCronRuntime(() => {}); cleanups.push(stop);
    stop(); resolve(3001); await flush();
    assert.equal(FakeSocket.instances.length, 0);
  });
});
