import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyIncrementalRuntimeEvent, getIncrementalMetrics } from '../../lib/live-stream/incremental-state';
import { applyRuntimeEvent } from '../../lib/stream-registry/apply-runtime-event';
import { buildServerSnapshot } from '../../lib/stream-registry/snapshot';
import type { ServerStreamState } from '../../lib/stream-registry/types';
import type { AgentRuntimeEvent, SessionStreamSnapshot } from '../../types';

function state(): ServerStreamState {
  const snapshot: SessionStreamSnapshot = { sessionId: 's', phase: 'active', streamingContent: '', streamingReasoning: '',
    streamingBlocks: [], toolUses: [], toolResults: [], streamingToolOutput: '', statusText: undefined,
    pendingPermission: null, permissionResolved: null, startedAt: 1, completedAt: null, error: null, errorCode: null,
    errorParams: null, finalMessageContent: null, pendingQuestions: [], lastUsage: null };
  return { sessionId: 's', sdkSessionId: '', snapshot, abortController: new AbortController(), startedAt: 1, lastEventTime: 1,
    accumulatedText: '', accumulatedReasoning: '', streamingBlocksArray: [], toolUsesArray: [], toolResultsArray: [],
    toolOutputAccumulated: '', toolTimeoutInfo: null, isIdleTimeout: false, sequence: 0, eventLog: [], runtimeListeners: new Set() };
}
const event = (type: AgentRuntimeEvent['type'], data: unknown, parent_tool_use_id?: string, task_index?: number): AgentRuntimeEvent => ({
  type, data: typeof data === 'string' ? data : JSON.stringify(data), parent_tool_use_id, task_index,
});

describe('incremental stream state', () => {
  it('appends 10000 background text deltas without string materialization or block array replacement', () => {
    const current = state();
    applyIncrementalRuntimeEvent(current, event('text', 'x'));
    const blocks = current.streamingBlocksArray;
    for (let i = 0; i < 9999; i++) applyIncrementalRuntimeEvent(current, event('text', 'x'));
    assert.equal(current.streamingBlocksArray, blocks);
    assert.equal(getIncrementalMetrics(current).materializations, 0);
    assert.equal(current.accumulatedText, 'x'.repeat(10000));
    assert.equal(current.streamingBlocksArray[0].content, current.accumulatedText);
    assert.equal(getIncrementalMetrics(current).materializations, 1);
  });

  it('keeps independent child task buffers and does not rebuild parent/children arrays per token', () => {
    const current = state();
    applyIncrementalRuntimeEvent(current, event('tool_use', { id: 'parent', name: 'Task', input: {} }));
    applyIncrementalRuntimeEvent(current, event('text', 'a', 'parent', 0));
    applyIncrementalRuntimeEvent(current, event('text', 'b', 'parent', 1));
    const blocks = current.streamingBlocksArray;
    const children = blocks[0].children;
    for (let i = 0; i < 1000; i++) {
      applyIncrementalRuntimeEvent(current, event('text', 'a', 'parent', 0));
      applyIncrementalRuntimeEvent(current, event('text', 'b', 'parent', 1));
    }
    assert.equal(current.streamingBlocksArray, blocks);
    assert.equal(current.streamingBlocksArray[0].children, children);
    assert.equal(getIncrementalMetrics(current).materializations, 0);
    assert.deepEqual(children?.map(child => child.content), ['a'.repeat(1001), 'b'.repeat(1001)]);
  });

  it('preserves established structural semantics at reasoning/tool/child/result/permission boundaries', t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 });
    const old = state(); const current = state();
    const events = [event('reasoning', 'think'), event('text', 'first'), event('text', ' tail'),
      event('tool_use', { id: 'parent', name: 'Task', input: {} }), event('text', 'child', 'parent', 0),
      event('tool_use', { id: 'inner', name: 'Read', input: {} }, 'parent', 0), event('text', 'new child', 'parent', 0),
      event('tool_result', { tool_use_id: 'inner', content: 'result' }, 'parent', 0),
      event('text', 'next'), event('permission_request', { permissionRequestId: 'p', toolName: 'Bash', toolInput: {} }),
      event('text', ' more'), event('permission_resolved', { permissionRequestId: 'p' }), event('keep_alive', ''), event('text', '!')];
    for (const item of events) { applyRuntimeEvent(old, item); applyIncrementalRuntimeEvent(current, item); }
    assert.deepEqual(structuredClone(buildServerSnapshot(current)), structuredClone(buildServerSnapshot(old)));
  });

  it('keeps alternating reasoning/text segments separate instead of copying previous segments into each new block', () => {
    const current = state();
    for (const [type, data] of [['reasoning', 'think-a'], ['text', 'text-a'], ['reasoning', 'think-b'], ['text', 'text-b']] as const) {
      applyIncrementalRuntimeEvent(current, { type, data });
    }
    assert.deepEqual(current.streamingBlocksArray.map(block => block.content), ['think-a', 'text-a', 'think-b', 'text-b']);
    assert.equal(current.accumulatedText, 'text-atext-b');
    assert.equal(current.accumulatedReasoning, 'think-athink-b');
  });

  it('retains complete 10MiB tool output, newline boundaries and progress semantics without joining in background', () => {
    const current = state();
    const chunk = 'x'.repeat(1024 * 1024);
    for (let i = 0; i < 10; i++) applyIncrementalRuntimeEvent(current, event('tool_output', chunk));
    applyIncrementalRuntimeEvent(current, event('tool_output', { _progress: true, tool_name: 'Bash', elapsed_time_seconds: 2 }));
    assert.equal(getIncrementalMetrics(current).materializations, 0);
    assert.equal(current.toolOutputAccumulated, Array(10).fill(chunk).join('\n'));
    applyIncrementalRuntimeEvent(current, event('tool_use', { id: 'next', name: 'Read', input: {} }));
    assert.equal(current.toolOutputAccumulated, '');
  });
});
