import assert from 'node:assert/strict';
import { it } from 'node:test';
import { DeltaEventDecoder } from '../../lib/live-stream/delta-event-decoder';
import { encodeRuntimeEvent, encodeDeltaBatches } from '../../lib/live-stream/event-codec';

const identity = { sessionId: 's', generationId: 'g', subscriptionEpoch: 'e' };
const original = { type: 'tool_output' as const, data: 'a\n"\u0000😀'.repeat(50000), parent_tool_use_id: 'p', task_index: 0 };
const batches = () => [...encodeDeltaBatches(encodeRuntimeEvent(original, 'g', 1, 1), identity)];

it('reconstructs an original large event exactly once, retaining partial applied checkpoints across batches', () => {
  const decoder = new DeltaEventDecoder();
  let appliedSeq = 0;
  const all = batches();
  for (let index = 0; index < all.length; index++) {
    const result = decoder.accept(all[index], { ...identity, appliedSeq });
    appliedSeq = result.throughSeq;
    assert.deepEqual(result.events, index === all.length - 1 ? [original] : []);
  }
  assert.equal(decoder.bufferedBytes, 0);
});

it('rejects an entire malformed batch without corrupting its previous partial checkpoint', () => {
  const decoder = new DeltaEventDecoder();
  const all = batches();
  let appliedSeq = decoder.accept(all[0], { ...identity, appliedSeq: 0 }).throughSeq;
  const bytes = decoder.bufferedBytes;
  const bad = structuredClone(all[1]);
  bad.operations.at(-1)!.payload.partIndex = 99999;
  assert.throws(() => decoder.accept(bad, { ...identity, appliedSeq }));
  assert.equal(decoder.bufferedBytes, bytes);
  const events = [];
  for (const batch of all.slice(1)) {
    const result = decoder.accept(batch, { ...identity, appliedSeq });
    appliedSeq = result.throughSeq; events.push(...result.events);
  }
  assert.deepEqual(events, [original]);
});

it('rejects wrong epochs and bounded-assembly overflow, and reset releases partial data', () => {
  const all = batches();
  const decoder = new DeltaEventDecoder(100);
  assert.throws(() => decoder.accept(all[0], { ...identity, appliedSeq: 0 }), /budget/);
  assert.equal(decoder.bufferedBytes, 0);
  const normal = new DeltaEventDecoder();
  assert.throws(() => normal.accept(all[0], { ...identity, subscriptionEpoch: 'wrong', appliedSeq: 0 }));
  normal.accept(all[0], { ...identity, appliedSeq: 0 });
  assert.ok(normal.bufferedBytes > 0);
  normal.reset();
  assert.equal(normal.bufferedBytes, 0);
});

it('validates reconstructed event metadata without incorrectly imposing a single-frame payload limit', () => {
  const large = { type: 'text' as const, data: 'hello', task_description: 'description'.repeat(10000) };
  const decoder = new DeltaEventDecoder();
  let appliedSeq = 0;
  const events = [];
  for (const batch of encodeDeltaBatches(encodeRuntimeEvent(large, 'g', 1, 1), identity)) {
    const result = decoder.accept(batch, { ...identity, appliedSeq });
    appliedSeq = result.throughSeq; events.push(...result.events);
  }
  assert.deepEqual(events, [large]);
});
