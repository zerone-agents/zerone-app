import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { systemHandler } from '../../lib/agent-client/stream-handlers';
import type { StreamContext } from '../../lib/agent-client/stream-handlers';
import { handleSSEEvent } from '../../hooks/useSSEStream/event-handlers';
import type { SSECallbacks } from '../../hooks/useSSEStream/event-handlers';
import type { SSEEvent } from '../../types';

function makeCtx(): { ctx: StreamContext; events: SSEEvent[] } {
  const events: SSEEvent[] = [];
  const ctx = {
    enqueue: (e: SSEEvent) => events.push(e),
    sessionId: 'test-session',
    agentRef: { current: null },
    agentOptions: {} as never,
    providerId: 'test',
    telegramOpts: {} as never,
  } as unknown as StreamContext;
  return { ctx, events };
}

describe('systemHandler retry branch', () => {
  it('emits a status SSE with title Retrying for retry subtype', () => {
    const { ctx, events } = makeCtx();
    const message = { type: 'system', subtype: 'retry', message: 'LLM 连接中断，正在重试 (1)' };
    systemHandler(message, ctx);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'status');
    const data = JSON.parse(events[0].data);
    assert.equal(data.title, 'Retrying');
    assert.equal(data.notification, true);
    assert.equal(data.message, 'LLM 连接中断，正在重试 (1)');
  });
});

describe('handleSSEEvent retry status', () => {
  it('calls onRetry and resets accumulated text to empty', () => {
    let retryMessage: string | undefined;
    const callbacks = {
      onRetry: (msg: string) => { retryMessage = msg; },
      onStatus: () => {},
    } as unknown as SSECallbacks;
    const event = {
      type: 'status' as const,
      data: JSON.stringify({ notification: true, title: 'Retrying', message: '重试 (1)' }),
    };
    const result = handleSSEEvent(event, '旧文本', new Map(), callbacks);
    assert.equal(retryMessage, '重试 (1)');
    assert.equal(result, '', 'transport accumulator must reset to empty on retry');
  });

  it('does not call onRetry for non-retry status', () => {
    let called = false;
    const callbacks = {
      onRetry: () => { called = true; },
      onStatus: () => {},
    } as unknown as SSECallbacks;
    const event = {
      type: 'status' as const,
      data: JSON.stringify({ notification: true, title: 'Warning', message: 'be careful' }),
    };
    handleSSEEvent(event, 'acc', new Map(), callbacks);
    assert.equal(called, false);
  });
});
