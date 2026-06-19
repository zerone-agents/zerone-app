import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { assistantHandler } from '../../lib/agent-client/stream-handlers';
import type { SSEEvent } from '../../types';

function makeCtx() {
  const enqueued: SSEEvent[] = [];
  return {
    ctx: {
      enqueue: (e: SSEEvent) => { enqueued.push(e); },
      sessionId: 's1',
      agentRef: { current: null },
      agentOptions: {} as never,
      providerId: 'p1',
      telegramOpts: {} as never,
    },
    enqueued,
  };
}

describe('assistantHandler usage emission', () => {
  it('emits a usage event when msg.usage is present', () => {
    const { ctx, enqueued } = makeCtx();
    assistantHandler(
      {
        type: 'assistant',
        uuid: 'a1',
        message: { role: 'assistant', content: [] },
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          total_input_tokens: 100,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      } as never,
      ctx as never,
      new Map(),
    );
    const usageEvent = enqueued.find((e) => e.type === 'usage');
    assert.ok(usageEvent, 'expected a usage event to be enqueued');
    const parsed = JSON.parse(usageEvent!.data);
    assert.equal(parsed.input_tokens, 100);
    assert.equal(parsed.total_input_tokens, 100);
  });

  it('does not emit a usage event when msg.usage is absent', () => {
    const { ctx, enqueued } = makeCtx();
    assistantHandler(
      { type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: [] } } as never,
      ctx as never,
      new Map(),
    );
    assert.equal(enqueued.some((e) => e.type === 'usage'), false);
  });
});
