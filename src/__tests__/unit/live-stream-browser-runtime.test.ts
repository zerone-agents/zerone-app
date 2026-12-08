import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { subscribeLiveSession, setLiveForeground, disposeLiveRuntime, getLiveConnectionState } from '../../lib/live-stream/browser-runtime';
import { getSessionSnapshot, getSessionStreamSummaries, subscribeSessionLifecycle, clearSessionStreamStore } from '../../lib/session-stream-store';
import { encodeRuntimeEvent, encodeDeltaBatches } from '../../lib/live-stream/event-codec';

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

describe('live browser runtime', () => {
  beforeEach(() => {
    FakeSocket.instances = []; clearSessionStreamStore();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { port: '3000' } } });
    Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: FakeSocket });
  });
  afterEach(() => {
    disposeLiveRuntime(); clearSessionStreamStore();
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
