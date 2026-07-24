import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { StreamRegistry } from '../../lib/stream-registry';
import { applySSEEvent } from '../../lib/stream-registry/apply-event';
import type { ServerStreamState } from '../../lib/stream-registry/types';
import type { SessionStreamSnapshot, SSEEvent } from '../../types';

function makeBaseSnapshot(sessionId = 's-1'): SessionStreamSnapshot {
  return {
    sessionId,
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

function sseEvent(type: string, data: unknown, extra: Partial<SSEEvent> = {}): SSEEvent {
  return {
    type: type as SSEEvent['type'],
    data: typeof data === 'string' ? data : JSON.stringify(data),
    ...extra,
  };
}

describe('applySSEEvent', () => {
  it('marks a subtask completed from the SDK 0.8 completion payload', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('tool_use', { id: 'parent-tool', name: 'MultiTask', input: {} }));
    applySSEEvent(state, sseEvent('subagent_done', {
      parent_tool_use_id: 'parent-tool',
      task_index: 0,
      task_description: 'Inspect the repository',
      status: 'aborted',
      output: null,
      error: 'Cancelled',
      tools_used: ['Read'],
      max_turns_hit: false,
    }, { parent_tool_use_id: 'parent-tool', task_index: 0 }));

    const parent = state.streamingBlocksArray.find((block) => block.toolId === 'parent-tool');
    const marker = parent?.children?.find((block) => block.isDoneMarker);
    assert.equal(marker?.subtaskStatus, 'aborted');
    assert.equal(marker?.isError, false);
  });

  it('text event appends to accumulatedText and creates a streaming text block', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('text', 'Hello'));
    applySSEEvent(state, sseEvent('text', ' world'));

    assert.equal(state.accumulatedText, 'Hello world');
    assert.equal(state.streamingBlocksArray.length, 1);
    assert.equal(state.streamingBlocksArray[0].type, 'text');
    assert.equal(state.streamingBlocksArray[0].content, 'Hello world');
    assert.equal(state.streamingBlocksArray[0].isStreaming, true);
  });

  it('reasoning event appends to accumulatedReasoning and creates a reasoning block', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('reasoning', 'Thinking'));
    applySSEEvent(state, sseEvent('reasoning', ' deeply'));

    assert.equal(state.accumulatedReasoning, 'Thinking deeply');
    assert.equal(state.streamingBlocksArray.length, 1);
    assert.equal(state.streamingBlocksArray[0].type, 'reasoning');
    assert.equal(state.streamingBlocksArray[0].content, 'Thinking deeply');
  });

  it('tool_use event inserts a tool_use block and registers in toolUsesArray', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('tool_use', { id: 'tu-1', name: 'read_file', input: { path: '/a' } }));

    assert.equal(state.toolUsesArray.length, 1);
    assert.equal(state.toolUsesArray[0].id, 'tu-1');
    assert.equal(state.toolUsesArray[0].name, 'read_file');

    const block = state.streamingBlocksArray.find((b) => b.type === 'tool_use');
    assert.ok(block, 'should insert a tool_use block');
    assert.equal(block!.toolId, 'tu-1');
    assert.equal(block!.toolName, 'read_file');
    assert.equal(block!.isStreaming, true);
  });

  it('tool_use event resets accumulatedText on top-level tool boundary', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('text', 'some text'));
    assert.equal(state.accumulatedText, 'some text');
    applySSEEvent(state, sseEvent('tool_use', { id: 'tu-1', name: 'read_file', input: {} }));
    assert.equal(state.accumulatedText, '', 'accumulatedText should reset on tool_use');
  });

  it('tool_result event inserts a tool_result block and registers in toolResultsArray', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('tool_use', { id: 'tu-1', name: 'read_file', input: { path: '/a' } }));
    applySSEEvent(state, sseEvent('tool_result', { tool_use_id: 'tu-1', content: 'file body', is_error: false }));

    assert.equal(state.toolResultsArray.length, 1);
    assert.equal(state.toolResultsArray[0].tool_use_id, 'tu-1');
    assert.equal(state.toolResultsArray[0].content, 'file body');

    const resultBlock = state.streamingBlocksArray.find((b) => b.type === 'tool_result');
    assert.ok(resultBlock, 'should insert a tool_result block');
    assert.equal(resultBlock!.toolId, 'tu-1');
    assert.equal(resultBlock!.content, 'file body');
    assert.equal(resultBlock!.isStreaming, false);
  });

  it('tool_result dedupes by tool_use_id in toolResultsArray', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('tool_use', { id: 'tu-1', name: 'read_file', input: {} }));
    applySSEEvent(state, sseEvent('tool_result', { tool_use_id: 'tu-1', content: 'first' }));
    applySSEEvent(state, sseEvent('tool_result', { tool_use_id: 'tu-1', content: 'second' }));

    assert.equal(state.toolResultsArray.length, 1);
    assert.equal(state.toolResultsArray[0].content, 'second');
  });

  it('multiple text + reasoning + tool events accumulate correctly', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('text', 'Hello'));
    applySSEEvent(state, sseEvent('reasoning', 'thinking'));
    applySSEEvent(state, sseEvent('text', ' world'));
    applySSEEvent(state, sseEvent('tool_use', { id: 'tu-1', name: 'ls', input: {} }));
    applySSEEvent(state, sseEvent('tool_result', { tool_use_id: 'tu-1', content: 'output' }));

    assert.equal(state.accumulatedText, '', 'text was reset by tool_use boundary');
    assert.equal(state.accumulatedReasoning, '', 'reasoning was also reset by tool_use boundary');
    assert.equal(state.toolUsesArray.length, 1);
    assert.equal(state.toolResultsArray.length, 1);
    // text block, reasoning block, second text block, tool_use block, tool_result block
    assert.equal(state.streamingBlocksArray.length, 5);
  });

  it('tool_output event accumulates into toolOutputAccumulated', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('tool_output', 'line 1'));
    applySSEEvent(state, sseEvent('tool_output', 'line 2'));

    assert.equal(state.toolOutputAccumulated, 'line 1\nline 2');
  });

  it('tool_output event with _progress JSON is a no-op for toolOutputAccumulated', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('tool_output', { _progress: true, tool_name: 'bash', elapsed_time_seconds: 5 }));
    assert.equal(state.toolOutputAccumulated, '');
  });

  it('usage event updates lastUsage on snapshot', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('usage', {
      input_tokens: 10,
      output_tokens: 20,
      total_input_tokens: 15,
      cache_read_input_tokens: 5,
      cache_creation_input_tokens: 0,
    }));

    assert.ok(state.snapshot.lastUsage);
    assert.equal(state.snapshot.lastUsage!.inputTokens, 10);
    assert.equal(state.snapshot.lastUsage!.outputTokens, 20);
    assert.equal(state.snapshot.lastUsage!.totalInputTokens, 15);
  });

  it('error event appends error display to accumulatedText', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('text', 'Hello'));
    applySSEEvent(state, sseEvent('error', 'something broke'));

    assert.ok(state.accumulatedText.includes('Hello'));
    assert.ok(state.accumulatedText.includes('**Error:**'));
    assert.ok(state.accumulatedText.includes('something broke'));
  });

  it('result event with usage applies lastUsage', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('result', { usage: { input_tokens: 5, output_tokens: 7 } }));

    assert.ok(state.snapshot.lastUsage);
    assert.equal(state.snapshot.lastUsage!.inputTokens, 5);
    assert.equal(state.snapshot.lastUsage!.outputTokens, 7);
  });

  it('result event with error subtype updates accumulatedText with error message', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('text', 'prefix'));
    applySSEEvent(state, sseEvent('result', { is_error: true, subtype: 'error_max_turns', num_turns: 5 }));

    assert.ok(state.accumulatedText.includes('Maximum turns'));
    assert.ok(state.accumulatedText.includes('5'));
  });

  it('permission_request event sets pendingPermission on snapshot', () => {
    const state = makeState();
    const perm = {
      permissionRequestId: 'pr-1',
      toolName: 'Bash',
      toolInput: { command: 'rm -rf' },
      toolUseId: 'tu-1',
    };
    applySSEEvent(state, sseEvent('permission_request', perm));

    assert.ok(state.snapshot.pendingPermission);
    assert.equal(state.snapshot.pendingPermission!.permissionRequestId, 'pr-1');
    assert.equal(state.snapshot.pendingPermission!.toolName, 'Bash');
    assert.equal(state.snapshot.permissionResolved, null);
  });

  it('user_question event appends to pendingQuestions', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('user_question', {
      questionId: 'q1',
      question: 'Continue?',
      options: ['yes', 'no'],
    }));

    assert.equal(state.snapshot.pendingQuestions.length, 1);
    assert.equal(state.snapshot.pendingQuestions[0].questionId, 'q1');
    assert.equal(state.snapshot.pendingQuestions[0].question, 'Continue?');
    assert.deepEqual(state.snapshot.pendingQuestions[0].options, [
      { label: 'yes' },
      { label: 'no' },
    ]);
  });

  it('user_question event preserves structured option descriptions', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('user_question', {
      question_id: 'q2',
      question: 'Choose a mode',
      options: [
        { label: 'Fast', description: 'Finish as soon as possible' },
        { label: 'Careful', description: 'Perform additional checks' },
      ],
    }));

    assert.deepEqual(state.snapshot.pendingQuestions[0].options, [
      { label: 'Fast', description: 'Finish as soon as possible' },
      { label: 'Careful', description: 'Perform additional checks' },
    ]);
  });

  it('question_resolved event removes only the answered question', () => {
    const state = makeState();
    state.snapshot.pendingQuestions = [
      { questionId: 'q1', question: 'First?' },
      { questionId: 'q2', question: 'Second?' },
    ];

    applySSEEvent(state, sseEvent('question_resolved', { questionId: 'q1' }));

    assert.deepEqual(state.snapshot.pendingQuestions, [
      { questionId: 'q2', question: 'Second?' },
    ]);
  });

  it('tool_timeout event sets toolTimeoutInfo', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('tool_timeout', { tool_name: 'bash', elapsed_seconds: 30 }));

    assert.ok(state.toolTimeoutInfo);
    assert.equal(state.toolTimeoutInfo!.toolName, 'bash');
    assert.equal(state.toolTimeoutInfo!.elapsedSeconds, 30);
  });

  it('compact event creates a compact streaming block', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('compact', { phase: 'start', text: 'Compressing...' }));

    const block = state.streamingBlocksArray.find((b) => b.type === 'compact');
    assert.ok(block);
    assert.equal(block!.compactPhase, 'start');
    assert.equal(block!.content, 'Compressing...');
    assert.equal(block!.isStreaming, true);
  });

  it('warning notification via status event appends a warning block', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('status', {
      notification: true,
      title: 'Warning',
      message: 'something concerning',
    }));

    const block = state.streamingBlocksArray.find((b) => b.type === 'warning');
    assert.ok(block);
    assert.equal(block!.content, 'something concerning');
  });

  it('retry notification via status event replaces text with retry banner', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('text', 'original text'));
    applySSEEvent(state, sseEvent('status', {
      notification: true,
      title: 'Retrying',
      attempt: 1,
      error_type: 'connection',
      delay_ms: 1000,
    }));

    assert.equal(state.accumulatedText, '', 'accumulatedText should reset on retry');
    const retryBlock = state.streamingBlocksArray.find(
      (b) => b.id === `retry-${state.sessionId}`,
    );
    assert.ok(retryBlock, 'should add a retry banner block');
    assert.equal(retryBlock!.retryAttempt, 1);
  });

  it('subagent text events update child text block via parent_tool_use_id', () => {
    const state = makeState();
    // First create a parent tool_use block
    applySSEEvent(state, sseEvent('tool_use', { id: 'tu-parent', name: 'Task', input: {} }));
    // Then send child text events
    applySSEEvent(state, sseEvent('text', 'child text', { parent_tool_use_id: 'tu-parent' }));
    applySSEEvent(state, sseEvent('text', ' more', { parent_tool_use_id: 'tu-parent' }));

    const parent = state.streamingBlocksArray.find((b) => b.toolId === 'tu-parent');
    assert.ok(parent, 'parent block should exist');
    assert.ok(parent!.children && parent!.children.length > 0, 'parent should have child blocks');
    const childText = parent!.children!.find((b) => b.type === 'text');
    assert.ok(childText);
    assert.equal(childText!.content, 'child text more');
  });

  it('unknown event type is a no-op', () => {
    const state = makeState();
    const before = state.accumulatedText;
    applySSEEvent(state, sseEvent('unknown_type', 'data'));
    assert.equal(state.accumulatedText, before);
  });

  it('lastEventTime is updated on every event', () => {
    const state = makeState({ lastEventTime: 0 });
    applySSEEvent(state, sseEvent('keep_alive', ''));
    assert.ok(state.lastEventTime > 0);
  });

  it('malformed JSON in tool_use is silently skipped', () => {
    const state = makeState();
    applySSEEvent(state, sseEvent('tool_use', '{not valid json'));
    assert.equal(state.toolUsesArray.length, 0);
    assert.equal(state.streamingBlocksArray.length, 0);
  });
});

describe('StreamRegistry consumeStream SSE parsing integration', () => {
  let reg: StreamRegistry;

  beforeEach(() => {
    reg = new StreamRegistry();
  });

  afterEach(() => {
    reg.dispose();
  });

  function makeFakeSSEStream(events: string[]): ReadableStream<string> {
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      start(controller) {
        for (const e of events) controller.enqueue(encoder.encode(e));
        controller.close();
      },
    }) as unknown as ReadableStream<string>;
  }

  it('updates snapshot when consuming a text event stream', async () => {
    const sessionId = 'apply-int-text';
    reg.register(
      sessionId,
      () => makeFakeSSEStream([
        'data: {"type":"text","data":"Hello"}\n\n',
        'data: {"type":"text","data":" world"}\n\n',
      ]),
      { sdkSessionId: 'sdk-int-text' },
    );

    await reg.waitForCompletion(sessionId);
    const snap = reg.getSnapshot(sessionId);
    assert.ok(snap);
    assert.equal(snap!.streamingContent, 'Hello world');
    assert.ok(snap!.streamingBlocks.length >= 1);
    assert.equal(snap!.streamingBlocks[0].type, 'text');
    assert.equal(snap!.streamingBlocks[0].content, 'Hello world');
  });

  it('updates snapshot when consuming a tool_use stream', async () => {
    const sessionId = 'apply-int-tool';
    reg.register(
      sessionId,
      () => makeFakeSSEStream([
        'data: {"type":"tool_use","data":"{\\"id\\":\\"tu-1\\",\\"name\\":\\"read_file\\",\\"input\\":{\\"path\\":\\"/a\\"}}"}\n\n',
        'data: {"type":"tool_result","data":"{\\"tool_use_id\\":\\"tu-1\\",\\"content\\":\\"file body\\",\\"is_error\\":false}"}\n\n',
      ]),
      { sdkSessionId: 'sdk-int-tool' },
    );

    await reg.waitForCompletion(sessionId);
    const snap = reg.getSnapshot(sessionId);
    assert.ok(snap);
    assert.equal(snap!.toolUses.length, 1);
    assert.equal(snap!.toolUses[0].name, 'read_file');
    assert.equal(snap!.toolResults.length, 1);
    assert.equal(snap!.toolResults[0].content, 'file body');
  });

  it('subscribe after completion delivers snapshot with accumulated content', async () => {
    const sessionId = 'apply-int-resubscribe';
    reg.register(
      sessionId,
      () => makeFakeSSEStream([
        'data: {"type":"text","data":"final answer"}\n\n',
      ]),
      { sdkSessionId: 'sdk-int-resub' },
    );

    await reg.waitForCompletion(sessionId);

    // Subscribe after stream completed — should get the snapshot.
    const sub = reg.subscribe(sessionId);
    assert.ok(sub);
    const reader = sub!.getReader();
    const decoder = new TextDecoder();
    let received = '';
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const result = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) =>
          setTimeout(() => resolve({ done: true, value: undefined }), 100),
        ),
      ]);
      if (result.done) break;
      if (result.value) received += decoder.decode(result.value, { stream: true });
      if (received.includes('final answer')) break;
    }
    await reader.cancel().catch(() => {});

    assert.match(received, /snapshot/);
    assert.match(received, /final answer/);
    assert.match(received, /completed/);
  });

  it('handles multi-chunk SSE events (event spanning two chunks)', async () => {
    const sessionId = 'apply-int-split';
    // Split a single SSE event across two chunks — the parser should buffer
    // and only apply the event once the full line is received.
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"type":"text","dat'));
        controller.enqueue(encoder.encode('a":"split chunk"}\n\n'));
        controller.close();
      },
    }) as unknown as ReadableStream<string>;

    reg.register(
      sessionId,
      () => stream,
      { sdkSessionId: 'sdk-int-split' },
    );

    await reg.waitForCompletion(sessionId);
    const snap = reg.getSnapshot(sessionId);
    assert.ok(snap);
    assert.equal(snap!.streamingContent, 'split chunk');
  });

  it('ignores non-data lines in SSE stream', async () => {
    const sessionId = 'apply-int-noise';
    reg.register(
      sessionId,
      () => makeFakeSSEStream([
        ': comment line\n',
        'event: ping\n',
        'data: {"type":"text","data":"real"}\n\n',
      ]),
      { sdkSessionId: 'sdk-int-noise' },
    );

    await reg.waitForCompletion(sessionId);
    const snap = reg.getSnapshot(sessionId);
    assert.ok(snap);
    assert.equal(snap!.streamingContent, 'real');
  });
});
