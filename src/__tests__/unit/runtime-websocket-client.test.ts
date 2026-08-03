import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { FilesystemRuntimeWebSocketEvent, RuntimeWebSocketMessage, SessionStreamSnapshot } from '../../types';

type TimerCallback = () => void;

const originalWindow = globalThis.window;
const originalWebSocket = globalThis.WebSocket;
const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
let timerCallbacks: TimerCallback[] = [];
let subscriptions: Array<() => void> = [];
let sequenceResets: Array<() => void> = [];

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];

  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  message(data: string): void {
    this.onmessage?.({ data });
  }

  close(): void {
    this.closeFromServer();
  }

  closeFromServer(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason: 'server closed' });
  }
}

function makeSnapshot(sessionId: string, startedAt = 1): SessionStreamSnapshot {
  return {
    sessionId,
    phase: 'active',
    streamingContent: '',
    streamingReasoning: '',
    streamingBlocks: [],
    toolUses: [],
    toolResults: [],
    streamingToolOutput: '',
    statusText: undefined,
    pendingPermission: null,
    permissionResolved: null,
    startedAt,
    completedAt: null,
    error: null,
    errorCode: null,
    errorParams: null,
    finalMessageContent: null,
    pendingQuestions: [],
    lastUsage: null,
  };
}

function makeSnapshotMessage(sessionId: string, seq: number, startedAt = 1): RuntimeWebSocketMessage {
  return {
    type: 'snapshot',
    sessionId,
    seq,
    startedAt,
    snapshot: makeSnapshot(sessionId, startedAt),
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function flushTimers(): Promise<void> {
  const callbacks = timerCallbacks;
  timerCallbacks = [];
  for (const callback of callbacks) callback();
  await flushMicrotasks();
}

async function loadClient() {
  FakeWebSocket.instances = [];
  timerCallbacks = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { electronAPI: { env: { getWebSocketPort: async () => 4321 } } },
  });
  Object.defineProperty(globalThis, 'WebSocket', {
    configurable: true,
    value: FakeWebSocket,
  });
  globalThis.setTimeout = ((callback: TimerHandler) => {
    if (typeof callback === 'function') timerCallbacks.push(callback as TimerCallback);
    return timerCallbacks.length as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = (() => undefined) as typeof clearTimeout;

  const moduleUrl = new URL('../../lib/runtime-websocket-client.ts', import.meta.url);
  moduleUrl.searchParams.set('test', crypto.randomUUID());
  return import(moduleUrl.href);
}

async function connectThroughSnapshot(sessionId: string, seq = 1) {
  const client = await loadClient();
  subscriptions.push(client.subscribeChatWebSocket(sessionId, () => {}));
  sequenceResets.push(() => client.resetChatWebSocketSequence(sessionId));
  await flushMicrotasks();
  const ws = FakeWebSocket.instances[0];
  ws.open();
  ws.message(JSON.stringify(makeSnapshotMessage(sessionId, seq)));
  return client;
}

async function reconnectAfterSnapshot(sessionId: string) {
  const client = await connectThroughSnapshot(sessionId);
  FakeWebSocket.instances[0].closeFromServer();
  await flushTimers();
  const replacement = FakeWebSocket.instances[1];
  replacement.open();
  return { client, replacement };
}

afterEach(() => {
  for (const unsubscribe of subscriptions) unsubscribe();
  subscriptions = [];
  for (const resetSequence of sequenceResets) resetSequence();
  sequenceResets = [];
  FakeWebSocket.instances.at(-1)?.closeFromServer();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: originalWebSocket });
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
  FakeWebSocket.instances = [];
  timerCallbacks = [];
});

describe('chat WebSocket connection state', () => {
  it('reuses one socket for chat session and cron subscriptions', async () => {
    const client = await loadClient();
    subscriptions.push(client.subscribeChatWebSocket('session-1', () => {}));
    subscriptions.push(client.subscribeCronRuntime(() => {}));

    await flushMicrotasks();

    assert.equal(FakeWebSocket.instances.length, 1);
  });

  it('restores filesystem resource subscriptions after reconnect', async () => {
    const client = await loadClient();
    const received: string[] = [];
    subscriptions.push(client.subscribeFilesystemRuntime(
      'watch-1',
      { kind: 'file', path: '/tmp/example.txt', baseDir: '/tmp' },
      (event: FilesystemRuntimeWebSocketEvent) => received.push(event.type),
    ));
    await flushMicrotasks();

    const first = FakeWebSocket.instances[0];
    first.open();
    assert.deepEqual(JSON.parse(first.sent[0]), {
      type: 'resource.subscribe',
      subscriptionId: 'watch-1',
      resource: 'filesystem',
      params: { kind: 'file', path: '/tmp/example.txt', baseDir: '/tmp' },
    });
    first.message(JSON.stringify({
      type: 'resource.event', subscriptionId: 'watch-1', event: 'changed',
    }));

    first.closeFromServer();
    await flushTimers();
    const replacement = FakeWebSocket.instances[1];
    replacement.open();

    assert.equal(received.at(-1), 'resource.event');
    assert.equal(JSON.parse(replacement.sent[0]).subscriptionId, 'watch-1');
  });

  it('accepts a new generation sequence one after a late old-generation snapshot', async () => {
    const client = await loadClient();
    const received: number[] = [];
    subscriptions.push(client.subscribeChatWebSocket('session-a', (message: RuntimeWebSocketMessage) => {
      received.push(message.seq ?? 0);
    }));
    sequenceResets.push(() => client.resetChatWebSocketSequence('session-a'));
    await flushMicrotasks();

    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.message(JSON.stringify(makeSnapshotMessage('session-a', 185, 10)));
    client.resetChatWebSocketSequence('session-a', 20);
    received.length = 0;

    ws.message(JSON.stringify(makeSnapshotMessage('session-a', 185, 10)));
    ws.message(JSON.stringify(makeSnapshotMessage('session-a', 1, 20)));

    assert.deepEqual(received, [1]);
  });

  it('stays connecting after open and becomes connected after the first snapshot', async () => {
    const client = await loadClient();
    subscriptions.push(client.subscribeChatWebSocket('session-a', () => {}));
    sequenceResets.push(() => client.resetChatWebSocketSequence('session-a'));
    await flushMicrotasks();

    const ws = FakeWebSocket.instances[0];
    ws.open();
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'connecting');

    ws.message(JSON.stringify(makeSnapshotMessage('session-a', 1)));
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'connected');
  });

  it('remains reconnecting after reopen until a valid snapshot arrives', async () => {
    const client = await connectThroughSnapshot('session-a');
    FakeWebSocket.instances[0].closeFromServer();
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'reconnecting');

    await flushTimers();
    const replacement = FakeWebSocket.instances[1];
    replacement.open();
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'reconnecting');

    replacement.message('{"type":"ping"}');
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'reconnecting');
    replacement.message(JSON.stringify(makeSnapshotMessage('session-a', 2)));
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'connected');
  });

  it('resubscribes after reconnect with the last accepted sequence', async () => {
    await connectThroughSnapshot('session-a', 7);
    FakeWebSocket.instances[0].closeFromServer();
    await flushTimers();
    const replacement = FakeWebSocket.instances[1];
    replacement.open();

    assert.deepEqual(JSON.parse(replacement.sent[0]), {
      type: 'subscribe',
      sessionId: 'session-a',
      sinceSeq: 7,
    });
  });

  it('remains reconnecting after a structurally malformed snapshot', async () => {
    const { client, replacement } = await reconnectAfterSnapshot('session-a');

    replacement.message(JSON.stringify({
      type: 'snapshot',
      sessionId: 'session-a',
      seq: 100,
      snapshot: {},
    }));

    assert.equal(client.getRuntimeWebSocketConnectionState(), 'reconnecting');
  });

  it('remains reconnecting after a valid snapshot for an unrelated session', async () => {
    const { client, replacement } = await reconnectAfterSnapshot('session-a');

    replacement.message(JSON.stringify(makeSnapshotMessage('session-b', 2)));

    assert.equal(client.getRuntimeWebSocketConnectionState(), 'reconnecting');
  });

  it('starts a new connection epoch as connecting after the last unsubscribe', async () => {
    const client = await loadClient();
    const unsubscribeA = client.subscribeChatWebSocket('session-a', () => {});
    sequenceResets.push(() => client.resetChatWebSocketSequence('session-a'));
    await flushMicrotasks();
    const first = FakeWebSocket.instances[0];
    first.open();
    first.message(JSON.stringify(makeSnapshotMessage('session-a', 101)));
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'connected');

    unsubscribeA();
    first.closeFromServer();
    subscriptions.push(client.subscribeChatWebSocket('session-b', () => {}));
    sequenceResets.push(() => client.resetChatWebSocketSequence('session-b'));
    await flushMicrotasks();
    const second = FakeWebSocket.instances[1];
    second.open();

    assert.equal(client.getRuntimeWebSocketConnectionState(), 'connecting');
    second.message(JSON.stringify(makeSnapshotMessage('session-b', 1)));
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'connected');
  });

  it('starts the next chat epoch as connecting when cron remains subscribed', async () => {
    const client = await loadClient();
    const unsubscribeChat = client.subscribeChatWebSocket('session-a', () => {});
    subscriptions.push(client.subscribeCronRuntime(() => {}));
    sequenceResets.push(() => client.resetChatWebSocketSequence('session-a'));
    await flushMicrotasks();

    const ws = FakeWebSocket.instances[0];
    ws.open();
    ws.message(JSON.stringify(makeSnapshotMessage('session-a', 101)));
    assert.equal(client.getRuntimeWebSocketConnectionState(), 'connected');

    unsubscribeChat();
    subscriptions.push(client.subscribeChatWebSocket('session-b', () => {}));
    sequenceResets.push(() => client.resetChatWebSocketSequence('session-b'));

    assert.equal(client.getRuntimeWebSocketConnectionState(), 'connecting');
  });
});
