import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getStreamRegistry } from '../../lib/stream-registry';
import type { AgentRuntimeEvent } from '../../types';
import type { StreamSignal } from '../../lib/live-stream/protocol';
import type { RuntimeStreamEvent } from '../../lib/stream-registry/types';
import { getDb } from '../../lib/db/connection';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { GC_DELAY_MS } from '../../lib/stream-registry/types';

function eventStream(events: AgentRuntimeEvent[]): ReadableStream<AgentRuntimeEvent> {
  return new ReadableStream({
    start(controller) {
      for (const event of events) controller.enqueue(event);
      controller.close();
    },
  });
}

describe('StreamRegistry typed runtime events', () => {
  afterEach(() => getStreamRegistry().dispose());

  it('retains failed/unreconciled persistence beyond the GC deadline and releases only the reconciled generation', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
    const db = getDb();
    db.prepare("INSERT OR IGNORE INTO chat_sessions(id) VALUES ('gc-proof')").run();
    const lifecycle = new StreamGenerationStore(db), registry = getStreamRegistry();
    const first = registry.register('gc-proof', () => eventStream([{ type: 'text', data: 'retained' }]), { sdkSessionId: '', lifecycle });
    const terminalSeq = await first.generation.terminalObserved;
    const proof = { sessionId: 'gc-proof', generationId: first.generation.generationId, committedThroughSeq: terminalSeq, commitToken: 'commit-a' };
    assert.throws(() => lifecycle.commitGenerationMessages(proof, () => { throw new Error('disk full'); }));
    t.mock.timers.tick(GC_DELAY_MS + 1);
    assert.equal(registry.getSnapshot('gc-proof', proof.generationId)?.streamingContent, 'retained');
    lifecycle.commitGenerationMessages(proof, () => []);
    t.mock.timers.tick(GC_DELAY_MS + 1);
    assert.ok(registry.getSnapshot('gc-proof', proof.generationId), 'commit alone is not a reconciliation barrier');
    let controller!: ReadableStreamDefaultController<AgentRuntimeEvent>;
    const second = registry.register('gc-proof', () => new ReadableStream({ start(value) { controller = value; } }), { sdkSessionId: '', lifecycle });
    lifecycle.reconcileGeneration('gc-proof', proof.generationId, proof.commitToken);
    assert.equal(registry.getSnapshot('gc-proof', proof.generationId), null);
    assert.ok(registry.getSnapshot('gc-proof', second.generation.generationId));
    controller.close(); await second.generation.terminalObserved;
  });

  it('reports runtime failure immediately and never reclassifies it as a successful completion', async t => {
    const registry = getStreamRegistry();
    const signals: StreamSignal[] = [];
    const broken = registry.subscribeSignals('failed', () => { throw new Error('closed transport'); });
    const stop = registry.subscribeSignals('failed', signal => signals.push(signal));
    t.after(() => { broken(); stop(); });
    let controller!: ReadableStreamDefaultController<AgentRuntimeEvent>;
    const stream = registry.register('failed', () => new ReadableStream({
      start(value) { controller = value; },
    }), { sdkSessionId: '' });
    t.after(() => { try { controller.close(); } catch { /* already closed */ } });
    controller.enqueue({ type: 'error', data: 'upstream failed' });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(signals[0].kind, 'failed');
    assert.equal(signals[0].summary.phase, 'error');
    assert.equal(registry.getSignals('failed', stream.generation.generationId)[0].summary.phase, 'error');
    controller.close();
    await stream.generation.terminalObserved;
    assert.equal(registry.getSnapshot('failed')?.phase, 'error');
    assert.equal(new Set(signals.map(signal => signal.eventId)).size, 1);
    assert.ok(signals.every(signal => signal.kind === 'failed'));
  });

  it('explicit session removal releases all terminal generations and their retention subscriptions', async () => {
    const db = getDb();
    db.prepare("INSERT OR IGNORE INTO chat_sessions(id) VALUES ('gc-purge')").run();
    const lifecycle = new StreamGenerationStore(db), registry = getStreamRegistry();
    const subscribe = lifecycle.subscribeInventory.bind(lifecycle);
    let listeners = 0;
    lifecycle.subscribeInventory = (id, callback) => {
      listeners++;
      const stop = subscribe(id, callback);
      return () => { listeners--; stop(); };
    };
    const first = registry.register('gc-purge', () => eventStream([]), { sdkSessionId: '', lifecycle });
    await first.generation.terminalObserved;
    const second = registry.register('gc-purge', () => eventStream([]), { sdkSessionId: '', lifecycle });
    await second.generation.terminalObserved;
    assert.equal(listeners, 2);
    registry.remove('gc-purge');
    assert.equal(listeners, 0);
    assert.equal(registry.getSnapshot('gc-purge', first.generation.generationId), null);
    assert.equal(registry.getSnapshot('gc-purge', second.generation.generationId), null);
  });

  it('does not resurrect retention listeners when a disposed stream finishes asynchronously', async () => {
    const db = getDb();
    db.prepare("INSERT OR IGNORE INTO chat_sessions(id) VALUES ('gc-dispose')").run();
    const lifecycle = new StreamGenerationStore(db), registry = getStreamRegistry();
    let subscriptions = 0;
    lifecycle.subscribeInventory = () => { subscriptions++; return () => {}; };
    let controller!: ReadableStreamDefaultController<AgentRuntimeEvent>;
    const stream = registry.register('gc-dispose', () => new ReadableStream({ start(value) { controller = value; } }), { sdkSessionId: '', lifecycle });
    registry.dispose(); controller.close();
    await stream.generation.terminalObserved;
    assert.equal(subscriptions, 0);
    assert.equal(registry.getSnapshot('gc-dispose'), null);
  });

  it('retains terminal generations and binds completion waiters to their original generation', async () => {
    const registry = getStreamRegistry();
    let firstController!: ReadableStreamDefaultController<AgentRuntimeEvent>;
    const first = registry.register('shared', () => new ReadableStream({
      start(controller) { firstController = controller; },
    }), { sdkSessionId: '' });
    const waiting = registry.waitForCompletion('shared');
    const second = registry.register('shared', () => eventStream([{ type: 'text', data: 'second' }]), { sdkSessionId: '' });
    firstController.enqueue({ type: 'text', data: 'first' });
    firstController.close();
    const [firstSeq, secondSeq, firstSnapshot] = await Promise.all([
      first.generation.terminalObserved, second.generation.terminalObserved, waiting,
    ]);
    assert.notEqual(first.generation.generationId, second.generation.generationId);
    assert.equal(firstSnapshot?.streamingContent, 'first');
    assert.equal(registry.getSnapshot('shared', first.generation.generationId)?.streamingContent, 'first');
    assert.equal(registry.getSnapshot('shared')?.streamingContent, 'second');
    assert.equal(registry.getSequence('shared', first.generation.generationId), firstSeq);
    assert.equal(registry.getSequence('shared', second.generation.generationId), secondSeq);
    registry.remove('shared', first.generation.generationId);
    assert.equal(registry.getSnapshot('shared')?.streamingContent, 'second');
  });

  it('tees typed events to the collector and builds a final snapshot', async () => {
    const registry = getStreamRegistry();
    const events: AgentRuntimeEvent[] = [
      { type: 'text', data: 'hello' },
      { type: 'text', data: ' world' },
      { type: 'done', data: '' },
    ];
    const { collectorStream } = registry.register(
      'typed-session',
      () => eventStream(events),
      { sdkSessionId: 'sdk-1' },
    );

    const collected: AgentRuntimeEvent[] = [];
    const reader = collectorStream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      collected.push(value);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(collected, events);
    assert.equal(registry.getSnapshot('typed-session')?.phase, 'completed');
    assert.equal(registry.getSnapshot('typed-session')?.streamingContent, 'hello world');
  });

  it('publishes sequenced runtime events without text framing', async () => {
    const registry = getStreamRegistry();
    let controller: ReadableStreamDefaultController<AgentRuntimeEvent> | undefined;
    const { collectorStream } = registry.register('live-session', () => new ReadableStream({
      start(value) { controller = value; },
    }), { sdkSessionId: 'sdk-2' });
    const collectorReader = collectorStream.getReader();
    const received: RuntimeStreamEvent['event'][] = [];
    registry.subscribeRuntime('live-session', ({ event }) => received.push(event));

    controller?.enqueue({ type: 'status', data: JSON.stringify({ title: 'Running' }) });
    await collectorReader.read();
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(received[0]?.type, 'status');
    assert.equal(registry.getSequence('live-session'), 1);
    controller?.close();
    await collectorReader.cancel();
  });

  it('latches interruption before registration', async () => {
    const registry = getStreamRegistry();
    let factoryCalled = false;
    registry.interruptOrLatch('pending-session');
    const { collectorStream } = registry.register('pending-session', () => {
      factoryCalled = true;
      return eventStream([]);
    }, { sdkSessionId: '' });
    const result = await collectorStream.getReader().read();

    assert.equal(factoryCalled, false);
    assert.equal(result.done, true);
  });
});
