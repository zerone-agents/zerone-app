import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { toTokenUsage } from '../../hooks/useSSEStream/event-handlers';

describe('toTokenUsage', () => {
  it('uses total_input_tokens when present', () => {
    const usage = toTokenUsage({
      input_tokens: 100,
      output_tokens: 50,
      total_input_tokens: 250,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 5,
    });
    assert.equal(usage.totalInputTokens, 250);
    assert.equal(usage.inputTokens, 100);
    assert.equal(usage.outputTokens, 50);
    assert.equal(usage.cacheReadTokens, 10);
    assert.equal(usage.cacheCreationTokens, 5);
  });

  it('falls back to input + cache_read + cache_creation when total_input_tokens absent', () => {
    const usage = toTokenUsage({
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 10,
      cache_creation_input_tokens: 5,
    });
    assert.equal(usage.totalInputTokens, 115);
  });

  it('defaults missing fields to 0', () => {
    const usage = toTokenUsage({});
    assert.equal(usage.inputTokens, 0);
    assert.equal(usage.outputTokens, 0);
    assert.equal(usage.totalInputTokens, 0);
    assert.equal(usage.cacheReadTokens, 0);
    assert.equal(usage.cacheCreationTokens, 0);
  });
});
