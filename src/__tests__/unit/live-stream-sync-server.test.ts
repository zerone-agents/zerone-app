import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { StreamSyncServer } from '../../lib/live-stream/sync-server';
import { encodeRuntimeEvent } from '../../lib/live-stream/event-codec';
import { encodedFrameBytes, validateDeltaBatch, type StreamDeltaBatch, type StreamSnapshotChunk } from '../../lib/live-stream/protocol';
import type { RuntimeStreamEvent } from '../../lib/stream-registry/types';
import type { SessionStreamSnapshot } from '../../types';
import { SnapshotAssembly } from '../../lib/live-stream/snapshot-codec';

function fixture() {
  const events = new Map<string, RuntimeStreamEvent[]>();
  const listeners = new Map<string, (event: RuntimeStreamEvent) => void>();
  const missing = new Set<string>();
  const snapshot = (sessionId: string): SessionStreamSnapshot => ({ sessionId, phase: 'active', startedAt: 1,
    streamingContent: 'x'.repeat(200_000), streamingReasoning: '', streamingBlocks: [], toolUses: [], toolResults: [],
    streamingToolOutput: '', pendingPermission: null, permissionResolved: null, pendingQuestions: [],
    completedAt: null, error: null, errorCode: null, errorParams: null, statusText: undefined, finalMessageContent: null });
  const registry = {
    getReplay(sessionId: string, _generation: string, since: number) {
      if (missing.has(sessionId)) return null;
      const all = events.get(sessionId) ?? [];
      return { headSeq: all.at(-1)?.seq ?? 0, events: all.filter(item => item.seq > since) };
    },
    getSnapshot: snapshot,
    getSequence(sessionId: string) { return events.get(sessionId)?.at(-1)?.seq ?? 0; },
    subscribeRuntime(sessionId: string, listener: (event: RuntimeStreamEvent) => void) {
      listeners.set(sessionId, listener);
      return () => { if (listeners.get(sessionId) === listener) listeners.delete(sessionId); };
    },
    subscribeSignals() { return () => {}; },
  };
  const sent: Array<StreamDeltaBatch | StreamSnapshotChunk> = [];
  const callbacks: Array<(error?: Error) => void> = [];
  let failures = 0;
  const socket = { readyState: 1, bufferedAmount: 0, send(data: string, callback: (error?: Error) => void) {
    sent.push(JSON.parse(data)); callbacks.push(callback);
  } };
  const server = new StreamSyncServer(registry, socket, () => { failures++; });
  const add = (sessionId: string, data = 'x'.repeat(1500)) => {
    const all = events.get(sessionId) ?? [];
    const next = encodeRuntimeEvent({ type: 'text', data }, 'g', 1, (all.at(-1)?.seq ?? 0) + 1);
    events.set(sessionId, [...all, ...next]);
    for (const item of next) listeners.get(sessionId)?.(item);
  };
  const subscribe = (sessionId: string, mode = 'foreground', sinceSeq = 0, subscriptionEpoch = 'e') => server.handle({
    type: 'stream.data-subscribe', protocolVersion: 2, sessionId, generationId: 'g', subscriptionEpoch, mode, sinceSeq,
  });
  const drain = () => {
    let count = 0;
    while (callbacks.length) { assert.ok(count++ < 10000, 'bounded callback drain'); callbacks.shift()!(); }
  };
  return { server, sent, callbacks, add, subscribe, drain, missing, socket, failures: () => failures, registry, listeners };
}

describe('live stream sync server', () => {
  it('serializes replay and postReplay events even when every send callback observes new events', t => {
    const f = fixture(); t.after(() => f.server.dispose());
    for (let i = 0; i < 100; i++) f.add('s');
    f.subscribe('s');
    for (let i = 0; i < 3; i++) { f.add('s'); f.callbacks.shift()!(); }
    f.drain();
    let appliedSeq = 0;
    for (const batch of f.sent) {
      assert.equal(batch.type, 'stream.delta-batch');
      const result = validateDeltaBatch(batch, { sessionId: 's', generationId: 'g', subscriptionEpoch: 'e', appliedSeq });
      assert.ok(result.ok);
      appliedSeq = result.throughSeq;
    }
    assert.equal(appliedSeq, 103);
  });

  it('explicit catchup replays from renderer 50 even after server has sent through 100', t => {
    const f = fixture(); t.after(() => f.server.dispose());
    for (let i = 0; i < 100; i++) f.add('s');
    f.subscribe('s'); f.drain();
    const before = f.sent.length;
    assert.equal(f.server.handle({ type: 'stream.catchup', sessionId: 's', generationId: 'g',
      replacesSubscriptionEpoch: 'e', subscriptionEpoch: 'new', sinceSeq: 50 }), true);
    f.drain();
    assert.equal((f.sent[before] as StreamDeltaBatch).fromSeq, 51);
    assert.equal(f.sent[before].subscriptionEpoch, 'new');
    assert.equal(f.sent.at(-1)?.throughSeq, 100);
  });

  it('replaces only the failing subscription and gives foreground priority after one bounded background frame', t => {
    const f = fixture(); t.after(() => f.server.dispose());
    f.add('background', 'x'.repeat(200_000));
    f.add('foreground', 'hello');
    f.subscribe('background', 'background');
    f.subscribe('foreground');
    f.server.handle({ type: 'stream.catchup', sessionId: 'background', generationId: 'g',
      replacesSubscriptionEpoch: 'e', subscriptionEpoch: 'replacement', sinceSeq: 0 });
    f.callbacks.shift()!();
    assert.equal(f.sent[1].sessionId, 'foreground');
    f.drain();
    assert.equal(f.failures(), 0);
    assert.ok(f.sent.slice(1).filter(frame => frame.sessionId === 'background').every(frame => frame.subscriptionEpoch === 'replacement'));
    assert.ok(f.sent.every(frame => encodedFrameBytes(frame) <= 65536));
    const fragments = f.sent.slice(1).filter(frame => frame.sessionId === 'background').flatMap(frame => (frame as StreamDeltaBatch).operations);
    assert.equal(JSON.parse(fragments.map(op => op.payload.data).join('')).data, 'x'.repeat(200_000));
  });

  it('keeps snapshot chunks behind one barrier and does not abandon a partial snapshot on promotion', t => {
    const f = fixture(); t.after(() => f.server.dispose());
    f.add('s', 'initial'); f.missing.add('s');
    f.subscribe('s', 'background');
    f.server.handle({ type: 'stream.set-mode', sessionId: 's', generationId: 'g', subscriptionEpoch: 'e', mode: 'foreground', sinceSeq: 0 });
    f.add('s', 'tail'); f.missing.delete('s');
    f.drain();
    const assembly = new SnapshotAssembly({ sessionId: 's', generationId: 'g', subscriptionEpoch: 'e' });
    let decoded: unknown;
    let sawDelta = false;
    for (const frame of f.sent) {
      if (frame.type === 'stream.snapshot-chunk') {
        assert.equal(sawDelta, false);
        decoded = assembly.accept(frame);
      } else {
        sawDelta = true;
        assert.equal(frame.fromSeq, 2);
      }
    }
    assert.equal((decoded as SessionStreamSnapshot).streamingContent.length, 200_000);
    assert.equal(sawDelta, true);
  });

  it('uses 75ms foreground and 1000ms background batching and releases all subscriptions on close', t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
    const f = fixture(); t.after(() => f.server.dispose());
    f.subscribe('a'); f.subscribe('b', 'background');
    f.add('a'); f.add('b');
    t.mock.timers.tick(74); assert.equal(f.sent.length, 0);
    t.mock.timers.tick(1); f.drain(); assert.equal(f.sent[0].sessionId, 'a');
    t.mock.timers.tick(925); f.drain(); assert.equal(f.sent[1].sessionId, 'b');
    f.server.dispose(); assert.equal(f.listeners.size, 0);
    f.add('a'); t.mock.timers.tick(5000); assert.equal(f.sent.length, 2);
  });

  it('closes an unhealthy shared transport once, rather than endlessly replaying peers', t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 });
    const f = fixture(); t.after(() => f.server.dispose());
    f.socket.bufferedAmount = 300_000;
    f.add('a'); f.subscribe('a');
    t.mock.timers.tick(25);
    t.mock.timers.tick(250);
    assert.equal(f.failures(), 1);
    assert.equal(f.listeners.size, 0);
    t.mock.timers.tick(5000); assert.equal(f.failures(), 1);
  });
});
