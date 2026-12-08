import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LiveStreamSync } from '../../lib/live-stream/sync-client';
import { encodeDeltaBatches, encodeRuntimeEvent } from '../../lib/live-stream/event-codec';
import { emptyStreamSnapshot } from '../../lib/live-stream/delta-reducer';
import { encodeSnapshot } from '../../lib/live-stream/snapshot-codec';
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
  it('restores a terminal generation without showing it as running before replay arrives', t => {
    const f = fixture(); t.after(() => f.client.dispose());
    f.client.setForeground('s');
    f.client.acceptControl({ ...inventory('s', 'a'), activeGeneration: {
      ...running('a'), state: 'terminal-awaiting-persist', headSeq: 2,
    } });

    assert.equal(f.views.at(-1)?.snapshot.phase, 'completed');
    assert.equal(f.views.at(-1)?.snapshot.completedAt, null, 'the terminal timestamp is not known before replay');
    assert.equal(f.views.at(-1)?.snapshot.streamingContent, '');
    assert.equal(f.data.at(-1)?.type, 'stream.data-subscribe', 'content replay remains required');
    assert.equal(f.data.at(-1)?.sinceSeq, 0, 'the inventory does not advance the content checkpoint');
  });

  it('keeps late replay non-running while awaiting persistence reconciliation', t => {
    const f = fixture(() => new Promise(() => {})); t.after(() => f.client.dispose());
    f.client.setForeground('s');
    f.client.acceptControl({ ...inventory('s', 'a'), activeGeneration: {
      ...running('a'), state: 'terminal-awaiting-persist', headSeq: 2,
    } });
    f.client.acceptData(f.batch('s', 'a', 'saved answer'));
    assert.equal(f.views.at(-1)?.snapshot.phase, 'completed');
    assert.equal(f.views.at(-1)?.snapshot.streamingContent, 'saved answer');

    f.client.acceptControl({ ...inventory('s', 'a', 2), activeGeneration: {
      ...running('a'), state: 'persisted-awaiting-reconciliation', headSeq: 2,
      persistedProof: { committedThroughSeq: 2, commitToken: 'token' },
    } });
    f.client.setForeground('t');
    f.client.setForeground('s');
    assert.equal(f.views.at(-1)?.snapshot.phase, 'completed');
    assert.equal(f.views.at(-1)?.snapshot.streamingContent, 'saved answer');
    assert.equal(f.control.some(message => message.type === 'stream.reconciled'), false,
      'a non-running view is not a persistence acknowledgement');
  });

  for (const phase of ['completed', 'stopped', 'error'] as const) {
    it(`preserves the exact ${phase} outcome after non-running terminal recovery`, t => {
      const f = fixture(); t.after(() => f.client.dispose());
      f.client.setForeground('s');
      f.client.acceptControl({ ...inventory('s', 'a'), activeGeneration: {
        ...running('a'), state: 'terminal-awaiting-persist', headSeq: 2,
      } });
      const identity = { sessionId: 's', generationId: 'a', subscriptionEpoch: f.epoch('s', 'a') };
      const checkpoint = { ...emptyStreamSnapshot('s', 1), streamingContent: 'partial answer',
        pendingQuestions: [{ questionId: 'old-question', question: 'Continue?' }],
        pendingPermission: { permissionRequestId: 'old-permission', toolName: 'Bash', toolInput: {} } };
      for (const frame of encodeSnapshot(checkpoint, identity, 'recovery', 1, 'retention-expired')) {
        assert.equal(f.client.acceptData(frame), true);
      }
      assert.equal(f.views.at(-1)?.snapshot.phase, 'completed');
      assert.equal(f.views.at(-1)?.snapshot.streamingContent, 'partial answer');
      assert.deepEqual(f.views.at(-1)?.snapshot.pendingQuestions, []);
      assert.equal(f.views.at(-1)?.snapshot.pendingPermission, null);
      const terminal = { phase, completedAt: 100, error: phase === 'error' ? 'Model failed' : null,
        errorCode: phase === 'error' ? 'streamError.general' : null, errorParams: null, isUserStopped: phase === 'stopped' };
      for (const batch of encodeDeltaBatches(encodeRuntimeEvent({ type: 'stream_terminal', data: JSON.stringify(terminal) }, 'a', 1, 2), identity)) {
        assert.equal(f.client.acceptData(batch), true);
      }
      assert.equal(f.views.at(-1)?.snapshot.phase, phase);
      assert.equal(f.views.at(-1)?.snapshot.completedAt, 100);
      assert.equal(f.views.at(-1)?.snapshot.error, terminal.error);
      assert.equal(f.views.at(-1)?.snapshot.isUserStopped, phase === 'stopped');
      assert.equal(f.views.at(-1)?.snapshot.streamingContent, 'partial answer');
    });
  }

  it('ignores already applied batches without replay or duplicated content', t => {
    const f = fixture(); t.after(() => f.client.dispose());
    f.client.setForeground('s'); f.client.acceptControl(inventory('s', 'a'));
    const batch = f.batch('s', 'a', 'once');
    assert.equal(f.client.acceptData(batch), true);
    const sent = f.data.length;
    assert.equal(f.client.acceptData(batch), true);
    assert.equal(f.data.length, sent);
    const document = f.client.getDocument({ sessionId: 's', generationId: 'a' })!;
    assert.equal(document.appliedSeq, 1);
    assert.equal(document.view().streamingContent, 'once');
    assert.equal(f.client.acceptData(f.batch('s', 'a', ' next', 2)), true);
    assert.equal(document.view().streamingContent, 'once next');
    assert.equal(f.client.acceptData({ ...batch, subscriptionEpoch: 'stale' }), false);
    assert.equal(f.client.acceptData({ ...batch, generationId: 'unknown' }), false);
    assert.equal(f.data.length, sent);
    assert.equal(f.client.acceptData({ ...batch, throughSeq: 3 }), false);
    assert.equal(document.appliedSeq, 2);
  });
  it('keeps a fragmented event intact when a previously applied fragment is repeated', t => {
    const f = fixture(); t.after(() => f.client.dispose());
    f.client.setForeground('s'); f.client.acceptControl(inventory('s', 'a'));
    const text = 'fragmented answer'.repeat(10000);
    const batches = [...encodeDeltaBatches(encodeRuntimeEvent({ type: 'text', data: text }, 'a', 1, 1),
      { sessionId: 's', generationId: 'a', subscriptionEpoch: f.epoch('s', 'a') })];
    assert.ok(batches.length > 1);
    for (const batch of batches) {
      assert.equal(f.client.acceptData(batch), true);
      assert.equal(f.client.acceptData(batch), true);
    }
    assert.equal(f.client.getDocument({ sessionId: 's', generationId: 'a' })!.view().streamingContent, text);
    assert.equal(f.data.some(message => message.type === 'stream.catchup'), false);
  });
  it('notifies an old interrupted generation once without changing the new generation summary', t => {
    const f = fixture(); t.after(() => f.client.dispose());
    const old: GenerationDescriptor = { ...running('a'), state: 'interrupted', interruptedAt: 100 };
    f.client.acceptControl(inventory('s', 'b', 2, [old]));
    const signal: StreamSignal = { type: 'stream.signal', sessionId: 's', generationId: 'a', eventId: 'restart-a', eventSeq: 0,
      kind: 'failed', action: 'terminal', reason: 'server-restart', emittedAt: 100, deliveryDeadlineAt: 1250,
      summary: { phase: 'error', pendingPermission: false, pendingQuestions: 0 } };
    f.client.acceptControl(signal); f.client.acceptControl(signal);
    f.client.acceptControl({ ...signal, reason: undefined, kind: 'permission', action: 'requested', eventId: 'late-permission',
      summary: { phase: 'active', pendingPermission: true, pendingQuestions: 0 } });
    assert.equal(f.notifications.length, 1);
    assert.equal(f.summaries.length, 0);
    assert.equal(f.control.filter(m => m.type === 'stream.signal-ack').length, 3);
    assert.equal(f.data.filter(m => m.type === 'stream.data-subscribe').length, 1);
    assert.equal(f.client.acceptControl({ type: 'stream.persisted', sessionId: 's', generationId: 'a', committedThroughSeq: 0, commitToken: 'fake' }), false);
  });
  it('stops recovery after durable interruption while retaining received content and sequence', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(); t.after(() => f.client.dispose());
    f.client.setForeground('s'); f.client.acceptControl(inventory('s', 'a'));
    f.client.acceptData(f.batch('s', 'a', 'received content'));
    f.client.acceptData(f.batch('s', 'a', 'gap', 3));
    const recovery = f.data.findLast(m => m.type === 'stream.catchup')!;
    f.client.acceptData({ type: 'stream.resync-required', sessionId: 's', generationId: 'a', subscriptionEpoch: recovery.subscriptionEpoch });
    const interrupted = { ...inventory('s', 'a', 2), activeGeneration: { ...running('a'), state: 'interrupted', interruptedAt: 100 } };
    assert.equal(f.client.acceptControl({ ...interrupted, activeGeneration: { ...interrupted.activeGeneration, interruptedAt: undefined } }), false);
    assert.equal(f.client.acceptControl(interrupted), true);
    assert.equal(f.client.acceptControl({ ...interrupted, activeGeneration: { ...interrupted.activeGeneration, interruptedAt: 101 } }), false);
    const document = f.client.getDocument({ sessionId: 's', generationId: 'a' })!;
    assert.equal(document.appliedSeq, 1);
    assert.equal(document.view().streamingContent, 'received content');
    assert.equal(document.view().phase, 'error');
    assert.equal(document.view().errorCode, 'chat.error.streamInterrupted');
    assert.ok(f.data.some(m => m.type === 'stream.data-unsubscribe'));
    f.data.length = 0;
    t.mock.timers.tick(10000);
    f.client.dataClosed(); f.client.dataOpened(); f.client.setForeground('s');
    assert.equal(f.client.acceptControl(interrupted), true);
    assert.deepEqual(f.data, []);
    assert.equal(f.client.acceptData(f.batch('s', 'a', 'late', 2, recovery.subscriptionEpoch as string)), false);
    assert.equal(document.view().streamingContent, 'received content');
    assert.equal(f.control.some(m => m.type === 'stream.reconciled'), false);
  });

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
