import assert from 'node:assert/strict';
import { it } from 'node:test';
import { encodeRuntimeEvent, encodeDeltaBatches } from '../../lib/live-stream/event-codec';
import { encodedFrameBytes, validateDeltaBatch } from '../../lib/live-stream/protocol';
import type { AgentRuntimeEvent } from '../../types';

it('fragments worst-case escaped events without changing original payload or metadata', () => {
  for (const type of ['tool_output', 'tool_use', 'text'] as const) {
    const original: AgentRuntimeEvent = { type, data: '\u0000"\\中文😀'.repeat(40000), parent_tool_use_id: 'parent', task_index: 2 };
    const events = encodeRuntimeEvent(original, 'g', 1, 1);
    assert.ok(events.length > 1);
    const batches = [...encodeDeltaBatches(events, { sessionId: 's', generationId: 'g', subscriptionEpoch: 'e' })];
    let appliedSeq = 0;
    for (const batch of batches) {
      assert.ok(encodedFrameBytes(batch) <= 65536);
      const result = validateDeltaBatch(batch, { sessionId: 's', generationId: 'g', subscriptionEpoch: 'e', appliedSeq });
      assert.ok(result.ok);
      appliedSeq = result.throughSeq;
    }
    assert.equal(appliedSeq, events.length);
    assert.deepEqual(JSON.parse(events.map(item => item.event.data).join('')), original);
  }
});

it('packs many small events without erasing any original sequence item', () => {
  const events = Array.from({ length: 10000 }, (_, i) => encodeRuntimeEvent({ type: 'text', data: 'hi' }, 'g', 1, i + 1)[0]);
  const batches = [...encodeDeltaBatches(events, { sessionId: 's', generationId: 'g', subscriptionEpoch: 'e' })];
  assert.ok(batches.length < 30);
  assert.equal(batches.flatMap(batch => batch.operations).length, 10000);
  assert.ok(batches.every(batch => encodedFrameBytes(batch) <= 65536));
});
