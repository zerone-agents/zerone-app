import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { assistantHandler, toolResultHandler } from '../../lib/agent-client/stream-handlers';
import type { AgentRuntimeEvent } from '../../types';

function makeCtx() {
  const enqueued: AgentRuntimeEvent[] = [];
  return {
    ctx: {
      enqueue: (e: AgentRuntimeEvent) => { enqueued.push(e); },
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
    );
    assert.equal(enqueued.some((e) => e.type === 'usage'), false);
  });
});

describe('toolResultHandler error emission', () => {
  it('preserves the SDK tool error flag for the renderer', () => {
    const { ctx, enqueued } = makeCtx();
    toolResultHandler(
      {
        type: 'tool_result',
        result: {
          tool_use_id: 'tool-1',
          tool_name: 'Memory',
          output: '当前会话没有关联工作区目录',
          is_error: true,
        },
      },
      ctx as never,
    );

    const resultEvent = enqueued.find((event) => event.type === 'tool_result');
    assert.ok(resultEvent, 'expected a tool result event');
    assert.equal(JSON.parse(resultEvent.data).is_error, true);
  });

  it('emits an empty task update when TodoWrite clears the list', () => {
    const { ctx, enqueued } = makeCtx();
    toolResultHandler(
      {
        type: 'tool_result',
        result: {
          tool_use_id: 'todo-1',
          tool_name: 'TodoWrite',
          output: 'No todos.',
          is_error: false,
          metadata: { todos: [] },
        },
      },
      ctx as never,
    );

    const taskUpdate = enqueued.find((event) => event.type === 'task_update');
    assert.ok(taskUpdate, 'expected an empty task update to clear the TodoList');
    assert.deepEqual(JSON.parse(taskUpdate.data).todos, []);
  });
});
