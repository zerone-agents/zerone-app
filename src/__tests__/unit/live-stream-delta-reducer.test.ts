import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { StreamDocument, emptyStreamSnapshot } from '../../lib/live-stream/delta-reducer';
import { encodeRuntimeEvent, encodeDeltaBatches } from '../../lib/live-stream/event-codec';
import { getStreamRegistry } from '../../lib/stream-registry';
import type { AgentRuntimeEvent } from '../../types';
import type { CanonicalRuntimeEvent } from '../../lib/stream-registry/types';

const identity = { sessionId: 's', generationId: 'g' };
function apply(document: StreamDocument, event: CanonicalRuntimeEvent): void {
  for (const batch of encodeDeltaBatches(encodeRuntimeEvent(event, 'g', 1, document.appliedSeq + 1), { ...identity, subscriptionEpoch: 'e' })) {
    document.applyBatch(batch, 'e');
  }
}

describe('live stream delta reducer', () => {
  it('applies background events without materializing a view, and keeps published views immutable', () => {
    const document = new StreamDocument(identity, 1);
    for (let i = 0; i < 1000; i++) apply(document, { type: 'text', data: 'x' });
    assert.equal(document.metrics.materializations, 0);
    const first = document.view();
    assert.equal(first.streamingContent, 'x'.repeat(1000));
    assert.equal(document.view(), first);
    apply(document, { type: 'text', data: 'tail' });
    assert.equal(first.streamingBlocks[0].content, 'x'.repeat(1000));
    assert.equal(document.view().streamingContent, 'x'.repeat(1000) + 'tail');
  });

  it('rejects malformed batches without advancing sequence or changing the published document', () => {
    const document = new StreamDocument(identity, 1);
    apply(document, { type: 'text', data: 'before' });
    const first = document.view();
    const [batch] = [...encodeDeltaBatches(encodeRuntimeEvent({ type: 'text', data: 'after' }, 'g', 1, 2), { ...identity, subscriptionEpoch: 'e' })];
    batch.operations.push({ fromSeq: 3, throughSeq: 3, kind: 'stream_terminal', payload: { data: '{}' } });
    batch.throughSeq = 3;
    assert.throws(() => document.applyBatch(batch, 'e'));
    assert.equal(document.appliedSeq, 1);
    assert.equal(document.view(), first);
  });

  it('replaces a recovery snapshot atomically and continues child accumulators from that checkpoint', () => {
    const document = new StreamDocument(identity, 1);
    const snapshot = emptyStreamSnapshot('s', 1);
    snapshot.streamingBlocks = [{ type: 'tool_use', id: 'parent', toolId: 'p', content: '{}', children: [
      { type: 'text', id: 'child', content: 'prefix', isStreaming: true, taskIndex: 0 },
    ] }];
    document.replaceSnapshot(snapshot, 100);
    const first = document.view();
    assert.throws(() => document.replaceSnapshot({ ...snapshot, streamingBlocks: [null] }, 200));
    assert.equal(document.appliedSeq, 100);
    assert.equal(document.view(), first);
    apply(document, { type: 'text', data: ' tail', parent_tool_use_id: 'p', task_index: 0 });
    assert.equal(document.view().streamingBlocks[0].children?.[0].content, 'prefix tail');
  });

  it('replays registry terminal state without appending an error a second time', async t => {
    const registry = getStreamRegistry();
    registry.dispose(); t.after(() => registry.dispose());
    const stream = registry.register('s', () => new ReadableStream<AgentRuntimeEvent>({ start(controller) {
      controller.enqueue({ type: 'text', data: 'partial' });
      controller.enqueue({ type: 'error', data: 'failed once' });
      controller.close();
    } }), { sdkSessionId: '' });
    const terminalSeq = await stream.generation.terminalObserved;
    const generationId = stream.generation.generationId;
    const source = registry.getSnapshot('s', generationId)!;
    const document = new StreamDocument({ sessionId: 's', generationId }, source.startedAt);
    for (const batch of encodeDeltaBatches(registry.getReplay('s', generationId, 0)!.events, { sessionId: 's', generationId, subscriptionEpoch: 'e' })) {
      document.applyBatch(batch, 'e');
    }
    assert.equal(document.appliedSeq, terminalSeq);
    assert.equal(document.view().phase, 'error');
    assert.equal(document.view().streamingContent, source.streamingContent);
    assert.equal(document.view().finalMessageContent, source.finalMessageContent);
    assert.equal(document.view().error, source.error);
  });
});
