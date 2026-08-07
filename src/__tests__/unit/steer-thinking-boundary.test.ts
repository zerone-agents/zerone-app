import assert from 'node:assert/strict';
import test from 'node:test';
import type { SDKPartialMessage } from '@zerone-agent/agent-sdk';

import {
  partialMessageHandler,
  type StreamContext,
} from '../../lib/agent-client/stream-handlers';

function makeContext(events: Array<{ type: string; data: string }>): StreamContext {
  return {
    enqueue: (event) => events.push({ type: event.type, data: event.data }),
    sessionId: 'thinking-steer-session',
    agentRef: { current: null },
    agentOptions: {},
    providerId: '',
    telegramOpts: {},
  };
}

test('a streamed thinking delta exposes an interrupt-safe steering boundary', () => {
  const events: Array<{ type: string; data: string }> = [];
  const boundary = partialMessageHandler({
    type: 'partial_message',
    partial: { type: 'thinking', text: 'working' },
  } as SDKPartialMessage, makeContext(events));

  assert.equal(boundary, 'thinking_delta');
  assert.deepEqual(events, [{ type: 'reasoning', data: 'working' }]);
});

test('streamed text does not expose the thinking steering boundary', () => {
  const boundary = partialMessageHandler({
    type: 'partial_message',
    partial: { type: 'text', text: 'answer' },
  } as SDKPartialMessage, makeContext([]));

  assert.equal(boundary, undefined);
});
