import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement, useEffect, useRef, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useMessageInput } from '../../hooks/useMessageInput';
import { useChatSendMessage } from '../../hooks/useChatSendMessage';
import { addPendingUserMessage, clearAllSessionCache, getPendingUserMessages, invalidateSessionCache } from '../../lib/session-cache';
import { mergeSessionHistory } from '../../lib/live-stream/reconcile-cache';
import { disposeLiveRuntime } from '../../lib/live-stream/browser-runtime';
import { clearSessionStreamStore } from '../../lib/session-stream-store';
import { getStreamsMap } from '../../lib/stream-session-manager/stream-blocks';
import type { Message } from '../../types';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
const originalFetch = globalThis.fetch;
class OfflineSocket {
  static OPEN = 1;
  readyState = 0;
  onclose: (() => void) | null = null;
  send(): void {}
  close(): void { this.readyState = 3; this.onclose?.(); }
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), {
    location: { port: '3000' },
    electronAPI: { agents: { fetch: async (path: string) => ({ ok: true, data: {
      success: true, data: path.includes('/agents') ? { agents: [] } : [],
    } }) } },
  }) });
  Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: OfflineSocket });
});
afterEach(() => {
  disposeLiveRuntime();
  for (const stream of getStreamsMap().values()) if (stream.gcTimer) clearTimeout(stream.gcTimer);
  getStreamsMap().clear(); clearSessionStreamStore(); clearAllSessionCache();
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow); else Reflect.deleteProperty(globalThis, 'window');
  if (originalSocket) Object.defineProperty(globalThis, 'WebSocket', originalSocket); else Reflect.deleteProperty(globalThis, 'WebSocket');
});

async function mountInput() {
  let input!: ReturnType<typeof useMessageInput>;
  let visible: Message[] = [];
  function Harness() {
    const [messages, setMessages] = useState<Message[]>([]);
    const pendingImageNoticesRef = useRef<string[]>([]);
    useChatSendMessage({ sessionId: 'compact-input', enabled: false, mode: 'code', currentModel: '',
      currentProviderId: '', selectedEffort: undefined, handleModeChange: () => {},
      pendingImageNoticesRef, messages, setMessages });
    const result = useMessageInput({ sessionId: 'compact-input', messages, onSend: () => {},
      onLocalUserMessage: message => setMessages(previous => [...previous, message]) });
    useEffect(() => { input = result; visible = messages; }, [result, messages]);
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Harness)); });
  return { root, get input() { return input; }, get visible() { return visible; } };
}

test('a compact input survives cache eviction and is replaced only by its own durable identity', async () => {
  let body: { sessionId: string; displayMessage: string; clientMessageId: string } | undefined;
  globalThis.fetch = async (url, init) => {
    if (String(url) === '/api/chat/compact') {
      body = JSON.parse(String(init?.body));
      return Response.json({ sessionId: 'compact-input', started: true });
    }
    return Response.json({ groups: [], options: {}, states: {} });
  };
  const harness = await mountInput();
  try {
    await act(async () => { harness.input.executeCompact(); });
    assert.ok(body);
    assert.match(body.clientMessageId, /^compact-command:[0-9a-f-]{36}$/);
    const pending = harness.visible[0];
    assert.equal(pending.id, `temp-${body.clientMessageId}`);
    assert.equal(pending.sdk_message_id, body.clientMessageId);
    assert.deepEqual(getPendingUserMessages('compact-input'), [pending]);
    invalidateSessionCache('compact-input');
    const old = { ...pending, id: 'old-command', sdk_message_id: 'compact-command:old' };
    const partial = mergeSessionHistory('compact-input', [], [old], { matchCachedUserEchoes: false });
    assert.deepEqual(partial.messages.map(message => message.id), ['old-command', pending.id]);
    assert.deepEqual(partial.acknowledgedPendingIds, []);
    const durable = { ...pending, id: 'stored-command', content: body.displayMessage };
    const restored = mergeSessionHistory('compact-input', [], [old, durable]);
    assert.deepEqual(restored.messages, [old, durable]);
    assert.deepEqual(restored.acknowledgedPendingIds, [pending.id]);
  } finally { await act(async () => harness.root.unmount()); }
});

test('a repeated compact confirmation does not replace an already active request', async () => {
  let starts = 0;
  globalThis.fetch = async url => {
    if (String(url) === '/api/chat/compact') starts++;
    return Response.json({ started: true, groups: [], options: {}, states: {} });
  };
  const harness = await mountInput();
  try {
    await act(async () => { harness.input.executeCompact(); harness.input.executeCompact(); });
    assert.equal(starts, 1);
    assert.equal(harness.visible.length, 1);
    assert.equal(getPendingUserMessages('compact-input').length, 1);
  } finally { await act(async () => harness.root.unmount()); }
});

for (const failure of ['no-history', 'busy', 'network'] as const) test(`a ${failure} compact start removes only its own optimistic input even after cache eviction`, async () => {
  let finishStart!: () => void;
  const response = new Promise<Response>((resolve, reject) => {
    finishStart = () => {
      if (failure === 'network') reject(new TypeError('Network unavailable'));
      else resolve(Response.json({ error: failure, code: failure === 'busy' ? 'SESSION_BUSY' : 'compact.noHistory' },
        { status: failure === 'busy' ? 409 : 400 }));
    };
  });
  globalThis.fetch = async url => String(url) === '/api/chat/compact'
    ? response : Response.json({ groups: [], options: {}, states: {} });
  const harness = await mountInput();
  try {
    await act(async () => { harness.input.executeCompact(); });
    const pending = harness.visible[0];
    assert.ok(pending);
    const next = { ...pending, id: 'temp-ordinary-next', sdk_message_id: undefined };
    addPendingUserMessage(next);
    invalidateSessionCache('compact-input');
    await act(async () => { finishStart(); });
    assert.deepEqual(harness.visible, []);
    assert.deepEqual(getPendingUserMessages('compact-input'), [next]);
  } finally { await act(async () => harness.root.unmount()); }
});
