import assert from 'node:assert/strict';
import test from 'node:test';
import { clearQueue, enqueueMessage, peekMessage, steerMessage } from '../../lib/message-queue';
import {
  RUNTIME_POLL_INTERVAL_MS,
  initQueueDrainer,
  registerSendFn,
  tryDrainNow,
  unregisterSendFn,
} from '../../lib/queue-drainer';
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

test('uses a one-second fallback rather than a high-frequency stream-status poll', () => {
  assert.equal(RUNTIME_POLL_INTERVAL_MS, 1_000);
});

test('drains immediately when the stream lifecycle reports completion', async () => {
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
  clearSessionStreamStore();
  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
  initQueueDrainer();
  setSessionSnapshot(sessionId, 1, activeSnapshot(sessionId));
  enqueueMessage(sessionId, { content: 'next' });
  registerSendFn(sessionId, async () => {
    sends += 1;
    return true;
  });

  tryDrainNow(sessionId);
  for (let attempt = 0; statusChecks === 0 && attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  setSessionSnapshot(sessionId, 2, { ...activeSnapshot(sessionId), phase: 'completed', completedAt: 2 });
  await new Promise((resolve) => setTimeout(resolve, 30));

  assert.equal(statusChecks, 2);
  assert.equal(sends, 1);
  assert.equal(peekMessage(sessionId), null);

  unregisterSendFn(sessionId);
  clearQueue(sessionId);
  clearSessionStreamStore();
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

test('drains a steered message after the DB runtime lock is released', async () => {
  const sessionId = 'queue-steer-handoff';
  const originalFetch = globalThis.fetch;
  let sends = 0;

  globalThis.fetch = async () => new Response(JSON.stringify({ active: true, dbActive: false }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
  clearSessionStreamStore();
  const id = enqueueMessage(sessionId, { content: 'insert next' });
  steerMessage(sessionId, id);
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

test('sends the promoted queue head when steering changes order during an active drain', async () => {
  const sessionId = 'queue-steer-reorder';
  const originalFetch = globalThis.fetch;
  const sent: string[] = [];
  let statusChecks = 0;

  globalThis.fetch = async () => {
    statusChecks += 1;
    return new Response(JSON.stringify({ active: statusChecks === 1 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  clearSessionStreamStore();
  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
  initQueueDrainer();
  setSessionSnapshot(sessionId, 1, activeSnapshot(sessionId));
  enqueueMessage(sessionId, { content: 'ordinary first' });
  const promotedId = enqueueMessage(sessionId, { content: 'promoted second' });
  registerSendFn(sessionId, async (content) => {
    sent.push(content);
    return true;
  });

  tryDrainNow(sessionId);
  for (let attempt = 0; statusChecks === 0 && attempt < 20; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  steerMessage(sessionId, promotedId);
  setSessionSnapshot(sessionId, 2, { ...activeSnapshot(sessionId), phase: 'stopped', completedAt: 2 });
  await new Promise((resolve) => setTimeout(resolve, 40));

  assert.deepEqual(sent, ['promoted second']);
  assert.equal(peekMessage(sessionId)?.content, 'ordinary first');

  unregisterSendFn(sessionId);
  clearQueue(sessionId);
  clearSessionStreamStore();
  globalThis.fetch = originalFetch;
});

for (const steer of [false, true]) {
  test('queued selection retains the original source on conflict, steer=' + steer, async t => {
    const sessionId = 'queued-skill-' + steer;
    const id = enqueueMessage(sessionId, {
      content: 'draft', skillName: 'summary', skillSourceId: 'local', badgeAppend: 'use summary',
    });
    if (steer) steerMessage(sessionId, id);
    const sent = Promise.withResolvers<string[]>();
    t.mock.method(globalThis, 'fetch', async () => Response.json({ active: false }));
    registerSendFn(sessionId, (text, _files, _append, _blocks, skill) => {
      sent.resolve([text, skill!.skillName, skill!.skillSourceId]);
      return false;
    });
    try {
      tryDrainNow(sessionId);
      assert.deepEqual(await sent.promise, ['draft', 'summary', 'local']);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(peekMessage(sessionId)?.id, id);
    } finally {
      unregisterSendFn(sessionId);
      clearQueue(sessionId);
    }
  });
}
