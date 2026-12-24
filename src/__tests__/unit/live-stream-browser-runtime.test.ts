import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { subscribeLiveSession, setLiveForeground, disposeLiveRuntime, getLiveConnectionState, hasLiveSubscriptions, refreshLiveSession, resetLiveSession } from '../../lib/live-stream/browser-runtime';
import { getSessionGenerationId, getSessionSnapshot, getSessionStreamSummaries, subscribeSessionLifecycle, subscribeSessionReconciled, clearSessionStreamStore } from '../../lib/session-stream-store';
import { acknowledgePendingUserMessages, addPendingUserMessage, clearAllSessionCache, clearPendingUserMessages, getPendingUserMessages, getSessionCache, invalidateSessionCache, setSessionCache } from '../../lib/session-cache';
import { encodeRuntimeEvent, encodeDeltaBatches } from '../../lib/live-stream/event-codec';
import { clearStreamAfterRollback, startStream } from '../../lib/stream-session-manager';

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeSocket.instances.push(this); }
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  open(): void { this.readyState = 1; this.onopen?.(); }
  receive(data: object): void { this.onmessage?.({ data: JSON.stringify(data) }); }
  close(): void { this.readyState = 3; this.onclose?.(); }
}
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
const inventory = (sessionId: string) => ({ type: 'stream.generation-inventory', sessionId, inventoryRevision: 1,
  activeGeneration: { generationId: 'g', state: 'running', startedAt: 1, headSeq: null, persistedProof: null }, unreconciledGenerations: [] });
const interrupted = { ...inventory('s'), inventoryRevision: 2,
  activeGeneration: { ...inventory('s').activeGeneration, state: 'interrupted', interruptedAt: 2, recoveredInputId: 'temp-first' } };
const original = { session_id: 's', id: 'temp-first', role: 'user' as const, content: 'same', created_at: '2026-01-01' };
const history = { messages: [
  { ...original, id: 'recovery:g', _recoveredInput: { clientMessageId: original.id } },
  { ...original, id: 'event:failure', role: 'error' as const, content: 'response interrupted' },
] };

describe('live browser runtime', () => {
  beforeEach(() => {
    FakeSocket.instances = []; clearSessionStreamStore();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { port: '3000' } } });
    Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: FakeSocket });
  });
  afterEach(() => {
    disposeLiveRuntime(); clearSessionStreamStore(); clearAllSessionCache();
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (originalSocket) Object.defineProperty(globalThis, 'WebSocket', originalSocket); else Reflect.deleteProperty(globalThis, 'WebSocket');
  });

  it('opens independent control/data sockets and publishes only foreground content to the production store', () => {
    subscribeLiveSession('s', () => {}); subscribeLiveSession('background', () => {}); setLiveForeground('s');
    assert.equal(FakeSocket.instances.length, 2);
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    assert.equal(control.sent[0].type, 'stream.control-subscribe');
    control.receive(inventory('s')); control.receive(inventory('background'));
    for (const sessionId of ['s', 'background']) {
      const sub = data.sent.find(message => message.type === 'stream.data-subscribe' && message.sessionId === sessionId)!;
      for (const batch of encodeDeltaBatches(encodeRuntimeEvent({ type: 'text', data: sessionId }, 'g', 1, 1),
        { sessionId, generationId: 'g', subscriptionEpoch: sub.subscriptionEpoch as string })) data.receive(batch);
    }
    assert.equal(getSessionSnapshot('s')?.streamingContent, 's');
    assert.equal(getSessionSnapshot('background'), null);
    setLiveForeground('background');
    assert.equal(getSessionSnapshot('background')?.streamingContent, 'background');
    assert.equal(getLiveConnectionState(), 'connected');
  });

  it('refreshes the interrupted input immediately without resending, duplicating the failure or acknowledging another identical send', async t => {
    const requests: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      requests.push(`${init.method ?? 'GET'} ${url.split('?')[0]}`);
      return Response.json(url.includes('/messages?') ? history : { session: { id: 's', title: 'test' } });
    });
    addPendingUserMessage(original);
    addPendingUserMessage({ ...original, id: 'temp-next' });
    const observed: string[][] = [];
    t.after(subscribeSessionReconciled(({ sessionId }) => {
      observed.push(getSessionCache(sessionId)?.messages.map(message => message.id) ?? []);
    }));
    subscribeLiveSession('s', () => {}); setLiveForeground('s');
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('s'));
    control.receive(interrupted);
    control.receive(interrupted);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(observed, [['recovery:g', 'event:failure', 'temp-next']]);
    assert.deepEqual(getPendingUserMessages('s').map(message => message.id), ['temp-next']);
    setLiveForeground(null); setLiveForeground('s');
    control.receive(interrupted);
    assert.equal(getSessionSnapshot('s'), null);
    assert.equal(getSessionStreamSummaries().get('s')?.active, false);
    assert.deepEqual(requests, ['GET /api/chat/sessions/s/messages', 'GET /api/chat/sessions/s']);
    assert.equal(control.sent.some(message => message.type === 'stream.reconciled'), false);
  });

  it('reconciles a checkpointed input without a recovery card or consuming its same-text retry', async t => {
    const saved = { ...original, id: 'sdk-record', _clientMessageId: original.id, sdk_message_id: 'sdk-user' };
    t.mock.method(globalThis, 'fetch', async (url: string) =>
      Response.json(url.includes('/messages?') ? { messages: [saved, history.messages[1]] } : { session: { id: 's' } }));
    addPendingUserMessage(original);
    addPendingUserMessage({ ...original, id: 'temp-next' });
    subscribeLiveSession('s', () => {}); setLiveForeground('s');
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('s'));
    control.receive(interrupted);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(getSessionCache('s')?.messages.map(m => m.id), ['sdk-record', 'event:failure', 'temp-next']);
    assert.deepEqual(getPendingUserMessages('s').map(m => m.id), ['temp-next']);
    assert.equal(getSessionSnapshot('s'), null);
    assert.equal(control.sent.some(message => message.type === 'stream.reconciled'), false);
  });

  for (const cached of [true, false]) it(`loads the failure even if navigation already acknowledged the early input checkpoint (cached: ${cached})`, async t => {
    const saved = { ...original, id: 'sdk-record', _clientMessageId: original.id, sdk_message_id: 'sdk-user' };
    if (cached) setSessionCache('s', { messages: [saved], hasMore: false, cachedAt: 0,
      sessionInfo: { title: 'test', model: '', providerId: '', workspaceDirectory: '', workingDirectory: '',
        permissionProfile: 'default', agentId: '', isUserBound: false } });
    t.mock.method(globalThis, 'fetch', async (url: string) =>
      Response.json(url.includes('/messages?') ? { messages: [saved, history.messages[1]] } : { session: { id: 's' } }));
    subscribeLiveSession('s', () => {}); setLiveForeground('s');
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('s'));
    control.receive(interrupted);
    resetLiveSession('other');
    invalidateSessionCache('other');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(getSessionCache('s')?.messages.map(m => m.id), ['sdk-record', 'event:failure']);
    assert.equal(getSessionSnapshot('s'), null);
  });

  for (const cached of [true, false]) it(`ignores delayed interrupted history after rollback when navigation already acknowledged the input (cached: ${cached})`, async t => {
    const saved = { ...original, id: 'sdk-record', _clientMessageId: original.id, sdk_message_id: 'sdk-user' };
    const sessionInfo = { title: 'test', model: '', providerId: '', workspaceDirectory: '', workingDirectory: '',
      permissionProfile: 'default' as const, agentId: '', isUserBound: false };
    if (cached) setSessionCache('s', { messages: [saved], hasMore: false, cachedAt: 0, sessionInfo });
    const page = Promise.withResolvers<Response>();
    const request = t.mock.method(globalThis, 'fetch', () => page.promise);
    let notifications = 0;
    t.after(subscribeSessionReconciled(() => { notifications++; }));
    subscribeLiveSession('s', () => {}); setLiveForeground('s');
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('s'));
    control.receive(interrupted);
    assert.equal(request.mock.callCount(), 1);
    // Exercise cache invalidation independently from the runtime cancellation.
    if (!cached) resetLiveSession('s');
    clearPendingUserMessages('s');
    invalidateSessionCache('s');
    setSessionCache('s', { messages: [], hasMore: false, cachedAt: 1, sessionInfo });
    page.resolve(Response.json({ messages: [saved, history.messages[1]] }));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(getSessionCache('s')?.messages.map(m => m.id), []);
    assert.equal(notifications, 0);
  });

  it('releases an interrupted subscription after rollback and does not fetch the removed turn on refresh', async t => {
    t.mock.method(Date, 'now', () => 1);
    Object.assign(window, { dispatchEvent: () => true });
    const page = Promise.withResolvers<Response>();
    let historyReads = 0;
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url === '/api/chat') return Response.json({ started: true, sessionId: 's' });
      if (url.includes('/messages?')) return ++historyReads === 1 ? page.promise : Response.json({ messages: [] });
      return Response.json({ session: { id: 's' } });
    });
    const leave = subscribeLiveSession('s', () => {});
    setLiveForeground('s');
    addPendingUserMessage(original);
    assert.ok(await startStream({ sessionId: 's', content: original.content, clientMessageId: original.id,
      mode: 'code', model: '', providerId: '' }));
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('s')); control.receive(interrupted);
    assert.equal(historyReads, 1);
    assert.equal(clearStreamAfterRollback('s'), true);
    clearPendingUserMessages('s');
    invalidateSessionCache('s');
    setLiveForeground(null);
    leave();
    page.resolve(Response.json(history));
    await new Promise(resolve => setImmediate(resolve));
    refreshLiveSession();
    if (control.readyState === 1) control.receive(interrupted);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual({ historyReads, subscribed: hasLiveSubscriptions(), generation: getSessionGenerationId('s'),
      phase: getSessionStreamSummaries().get('s')?.phase }, { historyReads: 1, subscribed: false, generation: undefined, phase: undefined });
  });

  it('releases a background recovery even if the view left before rollback succeeded', async t => {
    const page = Promise.withResolvers<Response>();
    t.mock.method(globalThis, 'fetch', async (url: string) =>
      url.includes('/messages?') ? page.promise : Response.json({ session: { id: 's' } }));
    const leave = subscribeLiveSession('s', () => {});
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('s')); control.receive(interrupted);
    leave();
    assert.equal(getSessionStreamSummaries().get('s')?.phase, 'error');
    assert.equal(hasLiveSubscriptions(), true);
    clearStreamAfterRollback('s');
    page.resolve(Response.json(history));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual({ subscribed: hasLiveSubscriptions(), phase: getSessionStreamSummaries().get('s')?.phase },
      { subscribed: false, phase: undefined });
  });

  it('rollback does not discard another session or a new active turn and its subscription', async t => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ messages: [] }));
    const leave = subscribeLiveSession('s', () => {});
    subscribeLiveSession('other', () => {});
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('other'));
    control.receive(inventory('s'));
    control.receive(interrupted);
    clearStreamAfterRollback('s');
    leave();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(control.sent.at(-1)?.sessionIds, ['other']);
    assert.equal(getSessionGenerationId('other'), 'g');
    subscribeLiveSession('s', () => {});
    setLiveForeground('s');
    control.receive({ ...inventory('s'), inventoryRevision: 3,
      activeGeneration: { ...inventory('s').activeGeneration, generationId: 'next', startedAt: 3 } });
    assert.equal(clearStreamAfterRollback('s'), false);
    assert.equal(getSessionGenerationId('s'), 'next');
    assert.equal(getSessionSnapshot('s')?.phase, 'active');
    assert.equal(getSessionStreamSummaries().get('other')?.active, true);
  });

  it('finishes the original session in the background after switching away during recovery', async t => {
    t.mock.method(globalThis, 'fetch', async (url: string) =>
      Response.json(url.includes('/messages?') ? history : { session: { id: 's' } }));
    addPendingUserMessage(original);
    const unsubscribe = subscribeLiveSession('s', () => {});
    setLiveForeground('s');
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('s'));
    control.receive(interrupted);
    setLiveForeground(null);
    unsubscribe();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(getSessionCache('s')?.messages.map(message => message.id), ['recovery:g', 'event:failure']);
    assert.equal(getSessionSnapshot('s'), null);
    assert.equal(control.readyState, 3);
    assert.equal(data.readyState, 3);
  });

  it('stops the live stream on history failure, then retries the read on reconnect', async t => {
    let offline = true;
    t.mock.method(globalThis, 'fetch', async (url: string) => offline ? new Response(null, { status: 503 })
      : Response.json(url.includes('/messages?') ? history : { session: { id: 's' } }));
    addPendingUserMessage(original);
    let phase: string | undefined;
    subscribeLiveSession('s', message => { if (message.type === 'view') phase = message.snapshot.phase; });
    setLiveForeground('s');
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('s'));
    control.receive(interrupted);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(phase, 'error');
    assert.equal(getSessionSnapshot('s')?.errorCode, 'chat.error.responseInterrupted');
    assert.deepEqual(getPendingUserMessages('s'), [original]);
    offline = false;
    control.receive(interrupted);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(getSessionSnapshot('s'), null);
    assert.deepEqual(getPendingUserMessages('s'), []);
  });

  it('clears the live error if navigation already recovered the input before the refresh returned', async t => {
    const page = Promise.withResolvers<Response>();
    t.mock.method(globalThis, 'fetch', () => page.promise);
    addPendingUserMessage(original);
    subscribeLiveSession('s', () => {}); setLiveForeground('s');
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('s'));
    control.receive(interrupted);
    const latest = { messages: [...history.messages, { ...original, id: 'another' }], hasMore: false, cachedAt: 0,
      sessionInfo: { title: 'test', model: '', providerId: '', workspaceDirectory: '', workingDirectory: '',
        permissionProfile: 'default' as const, agentId: '', isUserBound: false } };
    setSessionCache('s', latest);
    acknowledgePendingUserMessages('s', [original.id]);
    page.resolve(Response.json(history));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(getSessionCache('s'), latest);
    assert.equal(getSessionSnapshot('s'), null);
  });

  for (const change of ['rollback', 'new send'] as const) it(`ignores delayed interrupted history after ${change}`, async t => {
    const page = Promise.withResolvers<Response>();
    t.mock.method(globalThis, 'fetch', async (url: string) =>
      url.includes('/messages?') ? page.promise : Response.json({ session: { id: 's' } }));
    addPendingUserMessage(original);
    let notifications = 0;
    t.after(subscribeSessionReconciled(() => { notifications++; }));
    subscribeLiveSession('s', () => {}); setLiveForeground('s');
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('s'));
    control.receive(interrupted);
    if (change === 'rollback') clearAllSessionCache();
    else resetLiveSession('s', 3);
    addPendingUserMessage({ ...original, id: 'temp-next' });
    page.resolve(Response.json(history));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(getSessionCache('s'), undefined);
    assert.ok(getPendingUserMessages('s').some(message => message.id === 'temp-next'));
    assert.equal(notifications, 0);
  });

  it('updates sidebar/notification before control ACK while data has delivered no content', () => {
    subscribeLiveSession('s', () => {});
    const [control, data] = FakeSocket.instances; control.open(); data.open(); control.receive(inventory('s'));
    let notified = false;
    const stop = subscribeSessionLifecycle(event => {
      if (!event.signal) return;
      assert.equal(control.sent.some(message => message.type === 'stream.signal-ack'), false);
      assert.equal(getSessionStreamSummaries().get('s')?.needsApproval, true);
      notified = true;
    });
    control.receive({ type: 'stream.signal', sessionId: 's', generationId: 'g', eventId: 'g:1', eventSeq: 1,
      kind: 'permission', action: 'requested', emittedAt: 1000, deliveryDeadlineAt: 1250,
      summary: { phase: 'active', pendingPermission: true, pendingQuestions: 0 } });
    stop();
    assert.equal(notified, true);
    assert.equal(control.sent.at(-1)?.type, 'stream.signal-ack');
  });

  it('stops the same generation summary on terminal inventory without replacing its later exact outcome', () => {
    subscribeLiveSession('s', () => {}); setLiveForeground('s');
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    control.receive(inventory('s'));
    control.receive(inventory('s'));
    assert.equal(getSessionStreamSummaries().get('s')?.active, true);
    const terminalInventory = { ...inventory('s'), inventoryRevision: 2,
      activeGeneration: { ...inventory('s').activeGeneration, state: 'terminal-awaiting-persist', headSeq: 1 } };
    control.receive(terminalInventory);
    assert.equal(getSessionStreamSummaries().get('s')?.active, false);
    assert.equal(getSessionSnapshot('s')?.phase, 'completed');

    control.receive({ type: 'stream.signal', sessionId: 's', generationId: 'g', eventId: 'g:1', eventSeq: 1,
      kind: 'failed', action: 'terminal', emittedAt: 1000, deliveryDeadlineAt: 1250,
      summary: { phase: 'error', pendingPermission: false, pendingQuestions: 0 } });
    control.receive(terminalInventory);
    assert.equal(getSessionStreamSummaries().get('s')?.phase, 'error');
    assert.equal(getSessionStreamSummaries().get('s')?.completedAt, 1000);
  });

  it('forwards status metadata to existing session-manager callbacks even in the background', () => {
    const events: Record<string, unknown>[] = [];
    subscribeLiveSession('s', message => { if (message.type === 'event') events.push(message.event); });
    const [control, data] = FakeSocket.instances; control.open(); data.open(); control.receive(inventory('s'));
    const sub = data.sent.find(message => message.type === 'stream.data-subscribe')!;
    const event = { type: 'status' as const, data: JSON.stringify({ type: 'skills_updated', skills: ['test-skill'] }) };
    for (const batch of encodeDeltaBatches(encodeRuntimeEvent(event, 'g', 1, 1),
      { sessionId: 's', generationId: 'g', subscriptionEpoch: sub.subscriptionEpoch as string })) data.receive(batch);
    assert.deepEqual(events, [event]);
  });

  it('reconnects only the failed transport and suppresses messages from its old socket', t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
    subscribeLiveSession('s', () => {}); setLiveForeground('s');
    const [control, data] = FakeSocket.instances; control.open(); data.open(); control.receive(inventory('s'));
    const oldSub = data.sent.find(message => message.type === 'stream.data-subscribe')!;
    data.close(); t.mock.timers.tick(0);
    assert.equal(control.readyState, 1);
    const replacement = FakeSocket.instances[2]; assert.ok(replacement); replacement.open();
    const batch = [...encodeDeltaBatches(encodeRuntimeEvent({ type: 'text', data: 'stale' }, 'g', 1, 1),
      { sessionId: 's', generationId: 'g', subscriptionEpoch: oldSub.subscriptionEpoch as string })][0];
    data.receive(batch);
    assert.equal(getSessionSnapshot('s')?.streamingContent, '');
    assert.equal(replacement.sent[0].type, 'stream.data-subscribe');
    assert.notEqual(replacement.sent[0].subscriptionEpoch, oldSub.subscriptionEpoch);
  });

  it('closes both idle transports and cancels reconnect work after the final unsubscribe', t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
    const unsubscribe = subscribeLiveSession('s', () => {});
    const [control, data] = FakeSocket.instances; control.open(); data.open();
    data.close();
    unsubscribe(); unsubscribe();
    assert.equal(control.readyState, 3);
    t.mock.timers.tick(60000);
    assert.equal(FakeSocket.instances.length, 2);
  });

  it('does not create orphan sockets when unsubscribed during asynchronous port discovery', async () => {
    let resolvePort!: (port: number) => void;
    const port = new Promise<number>(resolve => { resolvePort = resolve; });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      electronAPI: { env: { getWebSocketPort: () => port } },
    } });
    const unsubscribe = subscribeLiveSession('s', () => {});
    unsubscribe(); resolvePort(3001);
    await Promise.resolve();
    assert.equal(FakeSocket.instances.length, 0);
  });
});
