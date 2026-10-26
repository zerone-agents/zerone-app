import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toTokenUsage } from '@/lib/token-usage';
import { toTokenUsage as rendererUsage } from '@/hooks/runtime-event-handlers';

test('OpenAI intermediate and final totals include cache only once', () => {
  const raw = { input_tokens: 550000, output_tokens: 100, cache_read_input_tokens: 535000 };
  const intermediate = rendererUsage({ ...raw, totalInputTokens: 550000 });
  const final = toTokenUsage({ ...raw, total_input_tokens: 550000 });
  assert.deepEqual(intermediate, final);
  assert.equal(intermediate.totalInputTokens + intermediate.outputTokens, 550100);
});

test('Anthropic normalized total and legacy cache components agree', () => {
  const raw = { input_tokens: 10000, cache_read_input_tokens: 535000, cache_creation_input_tokens: 5000 };
  assert.equal(toTokenUsage(raw).totalInputTokens, 550000);
  assert.equal(toTokenUsage({ ...raw, totalInputTokens: 550000 }).totalInputTokens, 550000);
});

test('explicit zero totals are preserved and snake case takes precedence', () => {
  const raw = { input_tokens: 100, cache_read_input_tokens: 50 };
  assert.equal(toTokenUsage({ ...raw, totalInputTokens: 0 }).totalInputTokens, 0);
  assert.equal(toTokenUsage({ ...raw, totalInputTokens: 150, total_input_tokens: 0 }).totalInputTokens, 0);
  assert.equal(toTokenUsage({}).totalInputTokens, 0);
});
