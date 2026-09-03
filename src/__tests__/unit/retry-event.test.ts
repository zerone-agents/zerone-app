import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { systemHandler } from '../../lib/agent-client/stream-handlers';
import type { StreamContext } from '../../lib/agent-client/stream-handlers';
import { handleRuntimeEvent } from '../../hooks/runtime-event-handlers';
import type { RuntimeEventCallbacks } from '../../hooks/runtime-event-handlers';
import type { AgentRuntimeEvent } from '../../types';
import {
  handleRetry,
  clearRetryBannerIfAny,
} from '../../lib/stream-session-manager/stream-blocks';
import type { ActiveStream } from '../../lib/stream-session-manager/stream-blocks';

function makeCtx(): { ctx: StreamContext; events: AgentRuntimeEvent[] } {
  const events: AgentRuntimeEvent[] = [];
  const ctx = {
    enqueue: (e: AgentRuntimeEvent) => events.push(e),
    sessionId: 'test-session',
    agentRef: { current: null },
    agentOptions: {} as never,
    providerId: 'test',
    telegramOpts: {} as never,
  } as unknown as StreamContext;
  return { ctx, events };
}

describe('systemHandler retry branch', () => {
  it('emits a retry status runtime event', () => {
    const { ctx, events } = makeCtx();
    const message = { type: 'system', subtype: 'retry', attempt: 1, error_type: 'connection', delay_ms: 1000 };
    systemHandler(message, ctx);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'status');
    const data = JSON.parse(events[0].data);
    assert.equal(data.title, 'Retrying');
    assert.equal(data.notification, true);
    assert.equal(data.attempt, 1);
    assert.equal(data.error_type, 'connection');
    assert.equal(data.delay_ms, 1000);
  });
});

describe('handleRuntimeEvent retry status', () => {
  it('calls onRetry and resets accumulated text to empty', () => {
    let retry: { attempt: number; errorType: string; delayMs: number } | undefined;
    const callbacks = {
      onRetry: (data: { attempt: number; errorType: string; delayMs: number }) => { retry = data; },
      onStatus: () => {},
    } as unknown as RuntimeEventCallbacks;
    const event = {
      type: 'status' as const,
      data: JSON.stringify({ notification: true, title: 'Retrying', attempt: 1, error_type: 'connection', delay_ms: 1000 }),
    };
    const result = handleRuntimeEvent(event, '旧文本', new Map(), callbacks);
    assert.deepEqual(retry, { attempt: 1, errorType: 'connection', delayMs: 1000 });
    assert.equal(result, '', 'transport accumulator must reset to empty on retry');
  });

  it('does not call onRetry for non-retry status', () => {
    let called = false;
    const callbacks = {
      onRetry: () => { called = true; },
      onStatus: () => {},
    } as unknown as RuntimeEventCallbacks;
    const event = {
      type: 'status' as const,
      data: JSON.stringify({ notification: true, title: 'Warning', message: 'be careful' }),
    };
    handleRuntimeEvent(event, 'acc', new Map(), callbacks);
    assert.equal(called, false);
  });
});

describe('handleRuntimeEvent subagent turn boundaries', () => {
  it('does not prefix text after a child tool call with the previous turn', () => {
    const textUpdates: string[] = [];
    const accumulatedByParent = new Map<string, string>();
    const callbacks = {
      onText: (text: string) => textUpdates.push(text),
      onToolUse: () => {},
    } as unknown as RuntimeEventCallbacks;
    const child = { parent_tool_use_id: 'task-1', task_index: 0 };

    handleRuntimeEvent({ ...child, type: 'text', data: 'previous turn' }, '', accumulatedByParent, callbacks);
    handleRuntimeEvent({
      ...child,
      type: 'tool_use',
      data: JSON.stringify({ id: 'grep-1', name: 'Grep', input: {} }),
    }, '', accumulatedByParent, callbacks);
    handleRuntimeEvent({ ...child, type: 'text', data: 'new turn' }, '', accumulatedByParent, callbacks);

    assert.deepEqual(textUpdates, ['previous turn', 'new turn']);
  });
});

function makeStream(): ActiveStream {
  return {
    sessionId: 'test-session',
    abortController: new AbortController(),
    snapshot: {
      sessionId: 'test-session',
      phase: 'active' as const,
      streamingContent: '',
      streamingReasoning: '',
      streamingBlocks: [],
      toolUses: [],
      toolResults: [],
      streamingToolOutput: '',
      statusText: undefined,
      pendingPermission: null,
      permissionResolved: null,
      startedAt: Date.now(),
      completedAt: null,
      error: null,
      errorCode: null,
      errorParams: null,
      finalMessageContent: null,
      pendingQuestions: [],
    },
    idleCheckTimer: null,
    lastEventTime: Date.now(),
    gcTimer: null,
    accumulatedText: '',
    accumulatedReasoning: '',
    streamingBlocksArray: [],
    toolUsesArray: [],
    toolResultsArray: [],
    toolOutputAccumulated: '',
    toolTimeoutInfo: null,
    isIdleTimeout: false,
    isUserStopped: false,
    sendMessageFn: null,
    _emitRafId: null,
    isRetrying: false,
  };
}

describe('handleRetry', () => {
  it('clears accumulated text and text blocks, upserts retry banner', () => {
    const stream = makeStream();
    stream.accumulatedText = '旧文本';
    stream.streamingBlocksArray = [
      { type: 'text', id: 't1', content: '旧文本' },
      { type: 'tool_use', id: 'tu1', toolName: 'bash', toolId: 'tu1', content: '{}' },
    ];

    handleRetry(stream, { attempt: 1, errorType: 'connection', delayMs: 1000 });

    assert.equal(stream.accumulatedText, '');
    assert.equal(stream.isRetrying, true);
    const textBlocks = stream.streamingBlocksArray.filter((b) => b.type === 'text');
    assert.equal(textBlocks.length, 0, 'text blocks must be removed');
    const retryBlocks = stream.streamingBlocksArray.filter((b) => b.id === 'retry-test-session');
    assert.equal(retryBlocks.length, 1, 'exactly one retry banner');
    assert.equal(retryBlocks[0].type, 'warning');
    assert.equal(retryBlocks[0].retryAttempt, 1);
    const toolBlocks = stream.streamingBlocksArray.filter((b) => b.type === 'tool_use');
    assert.equal(toolBlocks.length, 1, 'tool_use blocks must be preserved');
  });

  it('updates existing retry banner in-place (no stacking)', () => {
    const stream = makeStream();
    handleRetry(stream, { attempt: 1, errorType: 'connection', delayMs: 1000 });
    handleRetry(stream, { attempt: 2, errorType: 'connection', delayMs: 2000 });

    const retryBlocks = stream.streamingBlocksArray.filter((b) => b.id === 'retry-test-session');
    assert.equal(retryBlocks.length, 1, 'must not stack multiple banners');
    assert.equal(retryBlocks[0].retryAttempt, 2);
  });
});

describe('clearRetryBannerIfAny', () => {
  it('removes retry banner and resets flag when retrying', () => {
    const stream = makeStream();
    handleRetry(stream, { attempt: 1, errorType: 'connection', delayMs: 1000 });
    assert.equal(stream.isRetrying, true);

    clearRetryBannerIfAny(stream);

    assert.equal(stream.isRetrying, false);
    const retryBlocks = stream.streamingBlocksArray.filter((b) => b.id === 'retry-test-session');
    assert.equal(retryBlocks.length, 0);
  });

  it('is a no-op when not retrying', () => {
    const stream = makeStream();
    stream.streamingBlocksArray = [
      { type: 'text', id: 't1', content: 'hello' },
    ];

    clearRetryBannerIfAny(stream);

    assert.equal(stream.isRetrying, false);
    assert.equal(stream.streamingBlocksArray.length, 1, 'must not touch other blocks');
  });
});
