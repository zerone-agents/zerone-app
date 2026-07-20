import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildServerSnapshot } from '../../lib/stream-registry/snapshot';
import type { ServerStreamState } from '../../lib/stream-registry/types';
import type { SessionStreamSnapshot, StreamingBlock, ToolUseInfo, ToolResultInfo } from '../../types';

function makeBaseSnapshot(): SessionStreamSnapshot {
  return {
    sessionId: 's-1',
    phase: 'active',
    streamingContent: '',
    streamingReasoning: '',
    streamingBlocks: [],
    toolUses: [],
    toolResults: [],
    streamingToolOutput: '',
    statusText: undefined,
    pendingPermission: null,
    permissionResolved: null,
    startedAt: 1000,
    completedAt: null,
    error: null,
    errorCode: null,
    errorParams: null,
    finalMessageContent: null,
    pendingQuestions: [],
    lastUsage: null,
  };
}

function makeState(overrides: Partial<ServerStreamState> = {}): ServerStreamState {
  return {
    sessionId: 's-1',
    sdkSessionId: 'sdk-1',
    snapshot: makeBaseSnapshot(),
    subscribers: new Map(),
    abortController: new AbortController(),
    lastEventTime: Date.now(),
    startedAt: 1000,
    accumulatedText: '',
    accumulatedReasoning: '',
    streamingBlocksArray: [],
    toolUsesArray: [],
    toolResultsArray: [],
    toolOutputAccumulated: '',
    toolTimeoutInfo: null,
    isIdleTimeout: false,
    sequence: 0,
    eventLog: [],
    runtimeListeners: new Set(),
    ...overrides,
  };
}

describe('buildServerSnapshot', () => {
  it('reflects accumulated text and reasoning from state', () => {
    const state = makeState({
      accumulatedText: 'Hello world',
      accumulatedReasoning: 'Thinking deeply',
    });

    const snap = buildServerSnapshot(state);

    assert.equal(snap.streamingContent, 'Hello world');
    assert.equal(snap.streamingReasoning, 'Thinking deeply');
  });

  it('mirrors streaming blocks, tool uses, and tool results arrays', () => {
    const blocks: StreamingBlock[] = [
      { type: 'text', id: 't-1', content: 'block text', isStreaming: false },
    ];
    const toolUses: ToolUseInfo[] = [
      { id: 'tu-1', name: 'read_file', input: { path: '/a' } },
    ];
    const toolResults: ToolResultInfo[] = [
      { tool_use_id: 'tu-1', content: 'file body', is_error: false },
    ];

    const state = makeState({
      streamingBlocksArray: blocks,
      toolUsesArray: toolUses,
      toolResultsArray: toolResults,
      toolOutputAccumulated: 'raw output',
    });

    const snap = buildServerSnapshot(state);

    assert.equal(snap.streamingBlocks, blocks);
    assert.equal(snap.toolUses, toolUses);
    assert.equal(snap.toolResults, toolResults);
    assert.equal(snap.streamingToolOutput, 'raw output');
  });

  it('propagates phase and status fields from the inner snapshot', () => {
    const inner = makeBaseSnapshot();
    inner.phase = 'completed';
    inner.statusText = 'Done';
    inner.completedAt = 5000;

    const state = makeState({ snapshot: inner });

    const snap = buildServerSnapshot(state);

    assert.equal(snap.phase, 'completed');
    assert.equal(snap.statusText, 'Done');
    assert.equal(snap.completedAt, 5000);
  });

  it('uses state.startedAt (not snapshot.startedAt) for the snapshot', () => {
    const inner = makeBaseSnapshot();
    inner.startedAt = 999;

    const state = makeState({
      startedAt: 7777,
      snapshot: inner,
    });

    const snap = buildServerSnapshot(state);

    assert.equal(snap.startedAt, 7777);
  });

  it('propagates error fields from the inner snapshot', () => {
    const inner = makeBaseSnapshot();
    inner.error = 'something broke';
    inner.errorCode = 'E_OPS';
    inner.errorParams = { retryIn: 30 };

    const state = makeState({ snapshot: inner });

    const snap = buildServerSnapshot(state);

    assert.equal(snap.error, 'something broke');
    assert.equal(snap.errorCode, 'E_OPS');
    assert.deepEqual(snap.errorParams, { retryIn: 30 });
  });

  it('propagates pendingQuestions and finalMessageContent', () => {
    const inner = makeBaseSnapshot();
    inner.finalMessageContent = 'final answer';
    inner.pendingQuestions = [
      {
        questionId: 'q1',
        question: 'Continue?',
        options: [{ label: 'yes' }, { label: 'no' }],
      },
    ];

    const state = makeState({ snapshot: inner });

    const snap = buildServerSnapshot(state);

    assert.equal(snap.finalMessageContent, 'final answer');
    assert.equal(snap.pendingQuestions.length, 1);
    assert.equal(snap.pendingQuestions[0].questionId, 'q1');
  });

  it('produces a snapshot whose sessionId matches state.sessionId', () => {
    const state = makeState({ sessionId: 'session-xyz' });
    const snap = buildServerSnapshot(state);
    assert.equal(snap.sessionId, 'session-xyz');
  });
});
