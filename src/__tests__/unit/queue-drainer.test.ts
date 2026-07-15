import assert from 'node:assert/strict';
import test from 'node:test';
import { clearQueue, enqueueMessage, peekMessage } from '../../lib/message-queue';
import { registerSendFn, tryDrainNow, unregisterSendFn } from '../../lib/queue-drainer';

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
