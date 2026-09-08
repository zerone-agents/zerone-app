import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LiveStreamSync } from '../../lib/live-stream/sync-client';
import { encodeDeltaBatches, encodeRuntimeEvent } from '../../lib/live-stream/event-codec';
import type { GenerationDescriptor, PersistedProof, StreamSignal } from '../../lib/live-stream/protocol';
import type { SessionStreamSnapshot } from '../../types';

const running = (generationId: string): GenerationDescriptor => ({ generationId, startedAt: 1, state: 'running', headSeq: null, persistedProof: null });
const inventory = (sessionId: string, generationId: string, inventoryRevision = 1, unreconciledGenerations: GenerationDescriptor[] = []) => ({
  type: 'stream.generation-inventory', sessionId, inventoryRevision, activeGeneration: running(generationId), unreconciledGenerations,
});
function fixture(reconcile: (proof: PersistedProof) => Promise<PersistedProof> = async proof => proof) {
  const control: Array<Record<string, unknown>> = [];
  const data: Array<Record<string, unknown>> = [];
  const views: Array<{ sessionId: string; snapshot: SessionStreamSnapshot }> = [];
  const notifications: StreamSignal[] = []; const summaries: StreamSignal[] = []; const errors: string[] = [];
  const client = new LiveStreamSync({ sendControl: message => control.push(JSON.parse(JSON.stringify(message))),
    sendData: message => data.push(JSON.parse(JSON.stringify(message))), onView: (identity, snapshot) => views.push({ sessionId: identity.sessionId, snapshot }),
    onNotification: signal => notifications.push(signal), onSummary: signal => summaries.push(signal), reconcile,
    onProtocolError: reason => errors.push(reason) });
  client.setSessions(['s', 't']); client.controlOpened(); client.dataOpened();
  const epoch = (sessionId: string, generationId: string) => data.findLast(message => message.type === 'stream.data-subscribe'
    && message.sessionId === sessionId && message.generationId === generationId)!.subscriptionEpoch as string;
  const batch = (sessionId: string, generationId: string, data: string, firstSeq = 1, subscriptionEpoch = epoch(sessionId, generationId)) =>
    [...encodeDeltaBatches(encodeRuntimeEvent({ type: 'text', data }, generationId, 1, firstSeq), { sessionId, generationId, subscriptionEpoch })][0];
  return { client, control, data, views, notifications, summaries, errors, epoch, batch };
}

describe('live stream sync client', () => {
  it('rejects old revisions and equal-revision conflicts while retaining coexisting generations', t => {
    const f = fixture(); t.after(() => f.client.dispose());
    f.client.acceptControl(inventory('s', 'a'));
    f.client.acceptControl(inventory('s', 'b', 2, [running('a')]));
    assert.equal(f.client.acceptControl(inventory('s', 'a')), false);
    assert.equal(f.client.acceptControl(inventory('s', 'a', 2)), false);
    assert.equal(f.errors.length, 1);
    assert.ok(f.client.getDocument({ sessionId: 's', generationId: 'a' }));
    assert.ok(f.client.getDocument({ sessionId: 's', generationId: 'b' }));
    f.client.setForeground('s');
    const mode = f.data.filter(message => message.type === 'stream.set-mode').slice(-2);
    assert.deepEqual(mode.map(message => [message.generationId, message.mode]), [['a', 'background'], ['b', 'foreground']]);
  });

  it('publishes no background views and paints the complete cached document immediately on switching', t => {
    const f = fixture(); t.after(() => f.client.dispose());
    f.client.setForeground('s');
    f.client.acceptControl(inventory('s', 'a')); f.client.acceptControl(inventory('t', 'b'));
    f.views.length = 0;
    for (let i = 1; i <= 1000; i++) f.client.acceptData(f.batch('t', 'b', 'x', i));
    assert.equal(f.views.length, 0);
    assert.equal(f.client.getDocument({ sessionId: 't', generationId: 'b' })?.metrics.materializations, 0);
    f.client.setForeground('t');
    assert.equal(f.views.length, 1);
    assert.equal(f.views[0].snapshot.streamingContent, 'x'.repeat(1000));
  });

  it('deduplicates notifications, ACKs after applying the summary, and never advances content sequence from signals', t => {
    const f = fixture(); t.after(() => f.client.dispose());
    f.client.acceptControl(inventory('s', 'a'));
    const signal: StreamSignal = { type: 'stream.signal', sessionId: 's', generationId: 'a', eventId: 'a:1', eventSeq: 1,
      kind: 'permission', action: 'requested', emittedAt: 1000, deliveryDeadlineAt: 1250,
      summary: { phase: 'active', pendingPermission: true, pendingQuestions: 0 } };
    f.client.acceptControl(signal); f.client.acceptControl(signal);
    assert.equal(f.notifications.length, 1);
    assert.equal(f.control.filter(message => message.type === 'stream.signal-ack').length, 2);
    assert.equal(f.client.getDocument(signal)?.appliedSeq, 0);
    f.client.acceptControl(inventory('s', 'b', 2, [running('a')]));
    f.client.acceptControl({ ...signal, eventId: 'a:2', eventSeq: 2 });
    assert.equal(f.notifications.length, 1);
  });

  it('isolates malformed data recovery to one generation and rejects stale epoch frames', t => {
    const f = fixture(); t.after(() => f.client.dispose());
    f.client.acceptControl(inventory('s', 'a')); f.client.acceptControl(inventory('t', 'b'));
    const oldEpoch = f.epoch('s', 'a');
    assert.equal(f.client.acceptData(f.batch('s', 'a', 'gap', 2)), false);
    const recovery = f.data.findLast(message => message.type === 'stream.catchup')!;
    assert.equal(recovery.sinceSeq, 0); assert.equal(recovery.replacesSubscriptionEpoch, oldEpoch);
    assert.equal(f.client.acceptData(f.batch('s', 'a', 'stale', 1, oldEpoch)), false);
    f.client.acceptData(f.batch('s', 'a', 'correct', 1, recovery.subscriptionEpoch as string));
    f.client.acceptData(f.batch('t', 'b', 'healthy'));
    assert.equal(f.client.getDocument({ sessionId: 's', generationId: 'a' })?.view().streamingContent, 'correct');
    assert.equal(f.client.getDocument({ sessionId: 't', generationId: 'b' })?.view().streamingContent, 'healthy');
    assert.equal(f.data.filter(message => message.type === 'stream.catchup').length, 1);
  });

  it('retains an old generation until cache reconciliation and durable ACK, without releasing its new active peer', async t => {
    let resolve!: (proof: PersistedProof) => void;
    const f = fixture(() => new Promise(accept => { resolve = accept; })); t.after(() => f.client.dispose());
    f.client.acceptControl(inventory('s', 'a')); f.client.acceptData(f.batch('s', 'a', 'answer'));
    const proof = { sessionId: 's', generationId: 'a', committedThroughSeq: 1, commitToken: 'token' };
    const old: GenerationDescriptor = { ...running('a'), state: 'persisted-awaiting-reconciliation', headSeq: 1, persistedProof: proof };
    f.client.acceptControl(inventory('s', 'b', 2, [old]));
    await Promise.resolve();
    assert.equal(f.control.some(message => message.type === 'stream.reconciled'), false);
    assert.ok(f.client.getDocument(proof));
    resolve(proof); await new Promise<void>(accept => setImmediate(accept));
    assert.ok(f.control.some(message => message.type === 'stream.reconciled'));
    assert.ok(f.client.getDocument(proof));
    assert.equal(f.client.acceptControl({ type: 'stream.reconciled-ack', ...proof, commitToken: 'wrong', reconciledAt: 1000 }), false);
    assert.equal(f.client.acceptControl({ type: 'stream.reconciled-ack', ...proof, reconciledAt: 1000 }), true);
    assert.equal(f.client.getDocument(proof), undefined);
    assert.ok(f.client.getDocument({ sessionId: 's', generationId: 'b' }));
  });

  it('does not acknowledge a cache proof mismatch', async t => {
    const f = fixture(async proof => ({ ...proof, commitToken: 'wrong' })); t.after(() => f.client.dispose());
    f.client.acceptControl(inventory('s', 'a'));
    f.client.acceptControl({ type: 'stream.persisted', sessionId: 's', generationId: 'a', committedThroughSeq: 1, commitToken: 'token' });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(f.control.some(message => message.type === 'stream.reconciled'), false);
    assert.ok(f.client.getDocument({ sessionId: 's', generationId: 'a' }));
  });

  it('retries a lost reconciliation ACK without rereading messages and stops retrying after disposal', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
    let reads = 0;
    const f = fixture(async proof => { reads++; return proof; }); t.after(() => f.client.dispose());
    f.client.acceptControl(inventory('s', 'a'));
    f.client.acceptControl({ type: 'stream.persisted', sessionId: 's', generationId: 'a', committedThroughSeq: 1, commitToken: 'token' });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(f.control.filter(message => message.type === 'stream.reconciled').length, 1);
    t.mock.timers.tick(1000);
    assert.equal(f.control.filter(message => message.type === 'stream.reconciled').length, 2);
    assert.equal(reads, 1);
    f.client.dispose();
    t.mock.timers.tick(10000);
    assert.equal(f.control.filter(message => message.type === 'stream.reconciled').length, 2);
  });
});
