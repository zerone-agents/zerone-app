import assert from 'node:assert/strict';
import test from 'node:test';
import { isFinalizedStreamGeneration } from '../../lib/stream-generation';

test('a finalized runtime does not suppress a newer runtime in the same session', () => {
  const finalizedStartedAt = 100;

  assert.equal(isFinalizedStreamGeneration(100, finalizedStartedAt), true);
  assert.equal(isFinalizedStreamGeneration(101, finalizedStartedAt), false);
});
