import assert from 'node:assert/strict';
import test from 'node:test';
import { closeDb, createSession, getDb, StreamGenerationStore } from '../../lib/db';
import { resetStaleRuntimeState } from '../../lib/db/locks';
import { readAppHistory } from '../../lib/session-store/app-history';
import { rollbackAppMessage } from '../../lib/session-store/app-operations';
import { recordSessionError } from '../../lib/session-store/events';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';

async function checkpointInput() {
  assert.equal(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const { id } = createSession('Exit after acceptance');
  const generationId = crypto.randomUUID();
  const input = { clientMessageId: 'temp-' + crypto.randomUUID(), content: 'original request' };
  new StreamGenerationStore(getDb()).registerStreamGeneration(id, generationId, Date.now(), input);
  const runtime = await createAppSessionRuntime(id, generationId);
  const sid = runtime.agentOptions.sessionId!;
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator,
      { appSessionId: id, sessionId: sid, rootSessionId: sid }, { role: 'user', content: input.content }, true));
  } finally { await runtime.close(); }
  // Exit before a terminal event or a collector handoff.
  return { id, generationId };
}

async function restart(id: string) {
  closeDb();
  resetStaleRuntimeState();
  return (await readAppHistory(getDb(), id, { includeRecoveredInputs: true }))!.messages;
}

test('restart shows one interruption after a checkpointed input until the turn is rolled back', async t => {
  t.after(closeDb);
  const { id } = await checkpointInput();
  const messages = await restart(id);
  assert.deepEqual(messages.map(m => m.role), ['user', 'error']);
  assert.equal(messages[0].content, 'original request');
  assert.equal(messages[0]._recoveredInput, undefined);
  assert.equal(JSON.parse(messages[1].content).errorCode, 'chat.error.responseInterrupted');
  assert.deepEqual(await restart(id), messages);
  await rollbackAppMessage(id, messages[0].sources![0]);
  assert.deepEqual(await restart(id), []);
});

test('restart preserves an existing error and does not treat unsaved input as checkpointed', async t => {
  t.after(closeDb);
  const { id, generationId } = await checkpointInput();
  recordSessionError(getDb(), id, generationId, 'specific failure');
  const other = createSession('Exit before acceptance');
  const input = { clientMessageId: 'temp-' + crypto.randomUUID(), content: 'local copy' };
  new StreamGenerationStore(getDb()).registerStreamGeneration(other.id, generationId, Date.now(), input);
  assert.deepEqual((await restart(id)).map(m => m.content), ['original request', 'specific failure']);
  const unsaved = await restart(other.id);
  assert.equal(unsaved.length, 1);
  assert.equal(unsaved[0]._recoveredInput?.clientMessageId, input.clientMessageId);
});
