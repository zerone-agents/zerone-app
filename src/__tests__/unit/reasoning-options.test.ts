import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveReasoningOptions } from '@/lib/agent-client/resolve-config';

describe('resolveReasoningOptions', () => {
  it('uses explicit effort without also enabling a thinking budget', () => {
    assert.deepEqual(
      resolveReasoningOptions({ type: 'adaptive' }, 'high', 'anthropic-messages'),
      { effort: 'high' },
    );
  });

  it('keeps adaptive thinking when no effort was selected', () => {
    assert.deepEqual(
      resolveReasoningOptions({ type: 'adaptive' }, undefined, 'anthropic-messages'),
      { thinking: { type: 'enabled', budgetTokens: 4000 } },
    );
  });

  it('does not invent a default effort', () => {
    assert.deepEqual(
      resolveReasoningOptions(undefined, undefined, 'openai-completions'),
      {},
    );
  });
});
