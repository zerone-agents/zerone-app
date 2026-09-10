import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { encodedFrameBytes, MAX_DATA_FRAME_BYTES, validateDeltaBatch, validateSnapshotChunk } from '../../lib/live-stream/protocol';

const cursor = { sessionId: 's', generationId: 'g', subscriptionEpoch: 'e', appliedSeq: 4 };
const batch = {
  type: 'stream.delta-batch', sessionId: 's', generationId: 'g', subscriptionEpoch: 'e',
  fromSeq: 5, throughSeq: 7,
  operations: [{ fromSeq: 5, throughSeq: 7, kind: 'text', payload: { data: '你好' } }],
};

describe('live stream protocol', () => {
  it('rejects snapshot parts from another assembly or out of order', () => {
    const part = { type: 'stream.snapshot-chunk', ...cursor, snapshotId: 'snapshot', partIndex: 1,
      partCount: 3, throughSeq: 10, reason: 'sequence-gap', encodedChunk: 'payload' };
    const assembly = { ...cursor, snapshotId: 'snapshot', nextPartIndex: 1, partCount: 3, throughSeq: 10 };
    assert.equal(validateSnapshotChunk(part, assembly), true);
    for (const override of [{ partIndex: 2 }, { snapshotId: 'old' }, { partCount: 4 },
      { throughSeq: 11 }, { subscriptionEpoch: 'old' }, { encodedChunk: 'x'.repeat(MAX_DATA_FRAME_BYTES) }]) {
      assert.equal(validateSnapshotChunk({ ...part, ...override }, assembly), false);
    }
  });
  it('accepts a contiguous coalesced span without mutating input', () => {
    const before = JSON.stringify(batch);
    assert.deepEqual(validateDeltaBatch(batch, cursor), { ok: true, throughSeq: 7 });
    assert.equal(JSON.stringify(batch), before);
  });
  it('rejects wrong identities and unsafe sequence values', () => {
    for (const field of ['sessionId', 'generationId', 'subscriptionEpoch']) {
      assert.equal(validateDeltaBatch({ ...batch, [field]: 'other' }, cursor).ok, false);
    }
    for (const fromSeq of [6, NaN, Infinity, 5.5, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(validateDeltaBatch({ ...batch, fromSeq }, cursor).ok, false);
    }
  });
  it('validates canonical projection clocks before accepting a batch', () => {
    for (const projectionClock of [{ id: '', time: 1 }, { id: 'g:5', time: -1 }, { id: 'g:5', time: NaN }, { id: 'g:5' }]) {
      assert.equal(validateDeltaBatch({ ...batch, operations: [{ ...batch.operations[0], payload: { data: 'x', projectionClock } }] }, cursor).ok, false);
    }
    assert.equal(validateDeltaBatch({ ...batch, operations: [{ ...batch.operations[0], payload: { data: 'x', projectionClock: { id: 'g:5', time: 100 } } }] }, cursor).ok, true);
  });
  it('rejects missing spans, empty batches, and coalesced structural events', () => {
    for (const operations of [[],
      [{ fromSeq: 5, throughSeq: 6, kind: 'text', payload: { data: 'x' } }],
      [{ fromSeq: 5, throughSeq: 7, kind: 'done', payload: { data: '' } }],
      [{ fromSeq: 5, throughSeq: 7, kind: 'text', payload: { data: 3 } }],
    ]) assert.equal(validateDeltaBatch({ ...batch, operations }, cursor).ok, false);
  });
  it('enforces encoded UTF-8 size including JSON escaping and metadata', () => {
    assert.equal(encodedFrameBytes({ text: '你好\n' }), Buffer.byteLength(JSON.stringify({ text: '你好\n' })));
    const oversized = { ...batch, operations: [{ ...batch.operations[0], payload: { data: '界'.repeat(MAX_DATA_FRAME_BYTES) } }] };
    assert.equal(validateDeltaBatch(oversized, cursor).ok, false);
  });
});
