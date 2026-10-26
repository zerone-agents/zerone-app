import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyRuntimeEvent } from '../../lib/stream-registry/apply-runtime-event';
import type { AgentRuntimeEvent, SessionStreamSnapshot } from '../../types';
import type { ServerStreamState } from '../../lib/stream-registry/types';

function state(): ServerStreamState {
  const snapshot: SessionStreamSnapshot = {
    sessionId: 'session-1', phase: 'active', streamingContent: '', streamingReasoning: '',
    streamingBlocks: [], toolUses: [], toolResults: [], streamingToolOutput: '',
    statusText: undefined,
    pendingPermission: null, permissionResolved: null, startedAt: Date.now(), completedAt: null,
    error: null, errorCode: null, errorParams: null, finalMessageContent: null,
    pendingQuestions: [], lastUsage: null,
  };
  return {
    sessionId: 'session-1', sdkSessionId: '', snapshot,
    abortController: new AbortController(), lastEventTime: Date.now(), startedAt: Date.now(),
    accumulatedText: '', accumulatedReasoning: '', streamingBlocksArray: [], toolUsesArray: [],
    toolResultsArray: [], toolOutputAccumulated: '', toolTimeoutInfo: null, isIdleTimeout: false,
    sequence: 0, eventLog: [], runtimeListeners: new Set(),
  };
}

function event(type: AgentRuntimeEvent['type'], data: unknown): AgentRuntimeEvent {
  return { type, data: typeof data === 'string' ? data : JSON.stringify(data) };
}

describe('applyRuntimeEvent', () => {
  it('keeps cached input totals stable between intermediate usage and result', () => {
    const current = state();
    const raw = { input_tokens: 550000, output_tokens: 100, cache_read_input_tokens: 535000 };
    applyRuntimeEvent(current, event('usage', { ...raw, totalInputTokens: 550000 }));
    const intermediate = current.snapshot.lastUsage;
    assert.equal(intermediate?.totalInputTokens, 550000);
    applyRuntimeEvent(current, event('result', { usage: { ...raw, total_input_tokens: 550000 } }));
    assert.deepEqual(current.snapshot.lastUsage, intermediate);
  });

  it('accumulates text and reasoning deltas', () => {
    const current = state();
    applyRuntimeEvent(current, event('text', 'Hello'));
    applyRuntimeEvent(current, event('text', ' world'));
    applyRuntimeEvent(current, event('reasoning', 'Thinking'));
    assert.equal(current.accumulatedText, 'Hello world');
    assert.equal(current.accumulatedReasoning, 'Thinking');
  });

  it('tracks tool use and replaces duplicate tool results', () => {
    const current = state();
    applyRuntimeEvent(current, event('tool_use', { id: 'tool-1', name: 'read', input: { path: '/a' } }));
    applyRuntimeEvent(current, event('tool_result', { tool_use_id: 'tool-1', content: 'first' }));
    applyRuntimeEvent(current, event('tool_result', { tool_use_id: 'tool-1', content: 'second' }));
    assert.equal(current.toolUsesArray.length, 1);
    assert.equal(current.toolResultsArray.length, 1);
    assert.equal(current.toolResultsArray[0]?.content, 'second');
  });

  it('does not prefix subagent text after a child tool call with the previous turn', () => {
    const current = state();
    applyRuntimeEvent(current, {
      ...event('tool_use', { id: 'task-1', name: 'Task', input: {} }),
    });
    const child = { parent_tool_use_id: 'task-1', task_index: 0 };

    applyRuntimeEvent(current, { ...event('text', 'previous turn'), ...child });
    applyRuntimeEvent(current, {
      ...event('tool_use', { id: 'grep-1', name: 'Grep', input: {} }),
      ...child,
    });
    applyRuntimeEvent(current, { ...event('text', 'new turn'), ...child });

    const textBlocks = current.streamingBlocksArray[0]?.children?.filter((block) => block.type === 'text');
    assert.deepEqual(textBlocks?.map((block) => block.content), ['previous turn', 'new turn']);
  });

  it('tracks permission, question, usage, and error state', () => {
    const current = state();
    applyRuntimeEvent(current, event('permission_request', {
      permissionRequestId: 'perm-1', toolName: 'bash', toolInput: {},
    }));
    applyRuntimeEvent(current, event('user_question', {
      questionId: 'question-1', question: 'Continue?', options: ['Yes', 'No'],
    }));
    applyRuntimeEvent(current, event('usage', { input_tokens: 2, output_tokens: 3 }));
    applyRuntimeEvent(current, event('error', 'failed'));

    assert.equal(current.snapshot.pendingPermission?.permissionRequestId, 'perm-1');
    assert.equal(current.snapshot.pendingQuestions.length, 1);
    assert.equal(current.snapshot.lastUsage?.outputTokens, 3);
    assert.match(current.snapshot.error ?? '', /failed/);
  });
});
