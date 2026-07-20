import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isContextOverflowRisk } from '../../lib/model-switch-guard';

describe('isContextOverflowRisk', () => {
  it('returns true when used + buffer exceeds the target window', () => {
    assert.equal(isContextOverflowRisk(190_000, 200_000), true);
  });

  it('returns false when used + buffer is under the target window', () => {
    assert.equal(isContextOverflowRisk(100_000, 200_000), false);
  });

  it('returns false at exact equality (strict >)', () => {
    assert.equal(isContextOverflowRisk(180_000, 200_000), false);
  });

  it('honors a custom buffer', () => {
    assert.equal(isContextOverflowRisk(190_000, 200_000, 5_000), false);
    assert.equal(isContextOverflowRisk(190_000, 200_000, 20_000), true);
  });

  it('returns false when usedTokens is undefined/null', () => {
    assert.equal(isContextOverflowRisk(undefined, 200_000), false);
    assert.equal(isContextOverflowRisk(null, 200_000), false);
  });

  it('returns false when targetContextWindow is undefined/null', () => {
    assert.equal(isContextOverflowRisk(190_000, undefined), false);
    assert.equal(isContextOverflowRisk(190_000, null), false);
  });

  it('returns false when both are undefined', () => {
    assert.equal(isContextOverflowRisk(undefined, undefined), false);
  });
});
