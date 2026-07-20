import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { applyUsage } from '../../lib/stream-session-manager/stream-blocks';
import type { ActiveStream } from '../../lib/stream-session-manager/stream-blocks';

function makeStream(): ActiveStream {
  return {
    sessionId: 'test-session',
    abortController: new AbortController(),
    snapshot: {
      sessionId: 'test-session',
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
  };
}

describe('applyUsage', () => {
  it('sets snapshot.lastUsage and preserves it through emit', () => {
    const stream = makeStream();
    const usage = {
      inputTokens: 1,
      outputTokens: 2,
      totalInputTokens: 3,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    };
    applyUsage(stream, usage);
    assert.deepEqual(stream.snapshot.lastUsage, usage);
  });

  it('accepts null to clear usage', () => {
    const stream = makeStream();
    applyUsage(stream, null);
    assert.equal(stream.snapshot.lastUsage, null);
  });
});
