import assert from 'node:assert/strict';
import { it } from 'node:test';
import { encodeSnapshot, SnapshotAssembly } from '../../lib/live-stream/snapshot-codec';
import { encodedFrameBytes, MAX_DATA_FRAME_BYTES } from '../../lib/live-stream/protocol';

const identity = { sessionId: 's', generationId: 'g', subscriptionEpoch: 'e' };
it('snapshot codec reconstructs Unicode and escaped content from bounded frames', () => {
  const snapshot = { text: '你好😀\n"'.repeat(40000) };
  const frames = [...encodeSnapshot(snapshot, identity, 'id', 12, 'sequence-gap')];
  assert.ok(frames.length > 1);
  assert.ok(frames.every(frame => encodedFrameBytes(frame) <= MAX_DATA_FRAME_BYTES));
  const receiver = new SnapshotAssembly(identity);
  let result: unknown;
  for (const frame of frames) result = receiver.accept(frame);
  assert.deepEqual(result, snapshot);
});
it('snapshot codec rejects gaps and foreign epochs without returning partial state', () => {
  const frames = [...encodeSnapshot({ text: 'x'.repeat(100000) }, identity, 'id', 12, 'sequence-gap')];
  const receiver = new SnapshotAssembly(identity);
  assert.throws(() => receiver.accept({ ...frames[0], subscriptionEpoch: 'old' }));
  assert.equal(receiver.accept(frames[0]), undefined);
  assert.throws(() => receiver.accept(frames[0]));
});
it('snapshot assembly bounds memory and resets after a rejected assembly', () => {
  const receiver = new SnapshotAssembly(identity, 10);
  const [frame] = encodeSnapshot({ text: 'x'.repeat(30) }, identity, 'id', 12, 'sequence-gap');
  assert.throws(() => receiver.accept(frame), /budget/);
  assert.equal(receiver.bufferedBytes, 0);
});
