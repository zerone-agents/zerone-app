import assert from 'node:assert/strict';
import test from 'node:test';
import { clearQueue, enqueueMessage, peekMessage } from '../../lib/message-queue';
import { registerSendFn, tryDrainNow, unregisterSendFn } from '../../lib/queue-drainer';
import { clearSessionStreamStore, setSessionSnapshot } from '../../lib/session-stream-store';
import type { SessionStreamSnapshot } from '../../types';

function activeSnapshot(sessionId: string): SessionStreamSnapshot {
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
    startedAt: 1,
    completedAt: null,
    error: null,
    errorCode: null,
    errorParams: null,
    finalMessageContent: null,
    pendingQuestions: [],
  };
}

test('waits for the backend runtime to become idle before draining', async () => {
  const sessionId = 'queue-runtime-wait';
  const originalFetch = globalThis.fetch;
  let statusChecks = 0;
  let sends = 0;

  globalThis.fetch = async () => {
    statusChecks += 1;
    return new Response(JSON.stringify({ active: statusChecks === 1 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  enqueueMessage(sessionId, { content: 'next' });
  registerSendFn(sessionId, async () => {
    sends += 1;
    return true;
  });

  tryDrainNow(sessionId);
  await new Promise((resolve) => setTimeout(resolve, 150));

  assert.equal(statusChecks, 2);
  assert.equal(sends, 1);
  assert.equal(peekMessage(sessionId), null);

  unregisterSendFn(sessionId);
  clearQueue(sessionId);
  globalThis.fetch = originalFetch;
});

test('drains after recovering a stale client stream when the backend is idle', async () => {
  const sessionId = 'queue-stale-client-stream';
  const originalFetch = globalThis.fetch;
  let sends = 0;

  globalThis.fetch = async () => new Response(JSON.stringify({ active: false }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
  clearSessionStreamStore();
  setSessionSnapshot(sessionId, 1, activeSnapshot(sessionId));
  enqueueMessage(sessionId, { content: 'next' });
  registerSendFn(sessionId, async () => {
    sends += 1;
    return true;
  });

  tryDrainNow(sessionId);
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(sends, 1);
  assert.equal(peekMessage(sessionId), null);

  unregisterSendFn(sessionId);
  clearQueue(sessionId);
  clearSessionStreamStore();
  globalThis.fetch = originalFetch;
});
