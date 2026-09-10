import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { StreamReplayLog } from '../../lib/stream-registry/replay-log';

describe('generation replay retention', () => {
  const item = (seq: number) => ({ generationId: 'g', seq, startedAt: 1, event: { type: 'text' as const, data: 'hello' } });
  it('retains more than 256 events and declares an exact contiguous replay head', () => {
    const log = new StreamReplayLog('g');
    for (let seq = 1; seq <= 300; seq++) log.append(item(seq));
    const replay = log.replay(0);
    assert.equal(replay?.headSeq, 300);
    assert.equal(replay?.events.length, 300);
    assert.deepEqual(log.replay(300), { headSeq: 300, events: [] });
    assert.equal(log.replay(301), null);
  });
  it('reports retention gaps after byte and age eviction', () => {
    let now = 0;
    const log = new StreamReplayLog('g', { maxBytes: 200, maxAgeMs: 100, now: () => now });
    log.append(item(1)); log.append(item(2)); log.append(item(3));
    assert.ok(log.byteLength <= 200);
    assert.equal(log.replay(0), null);
    assert.equal(log.replay(2)?.events[0].seq, 3);
    now = 101;
    assert.equal(log.replay(2), null);
    assert.deepEqual(log.replay(3), { headSeq: 3, events: [] });
    assert.equal(log.byteLength, 0);
  });
  it('rejects generation/sequence corruption before changing the log', () => {
    const log = new StreamReplayLog('g');
    assert.throws(() => log.append({ ...item(1), generationId: 'old' }));
    assert.throws(() => log.append(item(2)));
    log.append(item(1));
    const result = log.replay(0)!;
    result.events[0].event.data = 'changed by caller';
    assert.equal(log.replay(0)?.events[0].event.data, 'hello');
  });
});
