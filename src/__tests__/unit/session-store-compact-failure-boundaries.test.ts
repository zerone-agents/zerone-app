import assert from 'node:assert/strict';
import test from 'node:test';
import type { NewRecord } from '@zerone-agent/agent-sdk/store';
import { getDb, closeDb, createSession, StreamGenerationStore } from '../../lib/db';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { finalizeGeneration } from '../../lib/session-store/generation';
import { readAppHistory, readGenerationMessages } from '../../lib/session-store/app-history';
import { recordCompactFailure } from '../../lib/session-store/events';
import { appendAppMessage, rollbackAppMessage } from '../../lib/session-store/app-operations';

function record(id: string, role: 'user' | 'assistant', content: string, second: number): NewRecord {
  return { recordId: id, actor: { kind: 'main' }, message: {
    id, role, content, timestamp: `2026-12-10T00:00:0${second}.000Z`,
  } };
}

async function generation(records: NewRecord[]) {
  const db = getDb(); db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session = createSession('Compact failure boundaries');
  const lifecycle = new StreamGenerationStore(db);
  lifecycle.registerStreamGeneration(session.id, 'generation', Date.now());
  const runtime = await createAppSessionRuntime(session.id, 'generation');
  const sid = runtime.agentOptions.sessionId!;
  try {
    await runtime.run(() => runtime.coordinator.execute(sid, { kind: 'checkpoint', expectedRevision: null,
      changeSet: { kind: 'checkpoint', branchId: 'b', newRecords: records } }));
  } finally { await runtime.close(); }
  lifecycle.markGenerationTerminal(session.id, 'generation', 1);
  finalizeGeneration(db, { appSessionId: session.id, generationId: 'generation' });
  const proof = lifecycle.readPersistedGeneration(session.id, 'generation')!.proof;
  return { db, session, proof };
}

test('retained failed compaction stays inline after repeated rollback and reopening SQLite', async t => {
  t.after(closeDb);
  const { db, session } = await generation([
    record('ru', 'user', 'Question', 0), record('ra', 'assistant', 'Answer', 1),
  ]);
  recordCompactFailure(db, session.id, 'generation', 'Failure', { createdAt: '2026-12-10T00:00:02.000Z' });
  const before = (await readAppHistory(db, session.id))!.messages;
  assert.equal(before.length, 2);
  for (let attempt = 0; attempt < 2; attempt++) {
    const next = await appendAppMessage(session.id, 'user', `Next question ${attempt}`);
    await appendAppMessage(session.id, 'assistant', 'Next answer');
    await rollbackAppMessage(session.id, next.sources[0]);
    const after = (await readAppHistory(getDb(), session.id))!.messages;
    assert.equal(after.length, 2, 'rollback must not split a retained failed compact into another work area');
    assert.deepEqual(after.map(message => message.content), before.map(message => message.content));
    assert.deepEqual(after[1].runtimeEventIds, before[1].runtimeEventIds);
    assert.equal(after[1].forkSource?.recordId, 'ra');
    closeDb();
    assert.deepEqual((await readAppHistory(getDb(), session.id))!.messages, after);
  }
});

test('automatic failure after a steering user belongs to the following work group in both read paths', async t => {
  t.after(closeDb);
  const { db, session, proof } = await generation([
    record('su', 'user', 'Question', 0), record('sa', 'assistant', 'First answer', 1),
    record('su2', 'user', 'Steer', 2), record('sa2', 'assistant', 'Second answer', 4),
  ]);
  recordCompactFailure(db, session.id, 'generation', 'Failure', { createdAt: '2026-12-10T00:00:03.000Z' });
  const messages = (await readAppHistory(db, session.id))!.messages;
  assert.equal(messages.length, 4);
  assert.equal(messages[1].content, 'First answer');
  assert.equal(messages[2].content, 'Steer');
  assert.deepEqual(JSON.parse(messages[3].content), [
    { type: 'compact', phase: 'failed', error: 'Failure' }, { type: 'text', text: 'Second answer' },
  ]);
  assert.equal(messages[3].created_at, '2026-12-10T00:00:03.000Z');
  const handoff = readGenerationMessages(db, session.id, 'generation', proof.commitToken);
  assert.equal(handoff.status, 200);
  assert.deepEqual(handoff.body.messages, messages);
});

test('rollback of a steering turn cannot move its failed compaction into earlier retained work', async t => {
  t.after(closeDb);
  const { db, session } = await generation([
    record('du', 'user', 'Question', 0), record('da', 'assistant', 'Retained answer', 1),
    record('du2', 'user', 'Removed steer', 2), record('da2', 'assistant', 'Removed answer', 4),
  ]);
  recordCompactFailure(db, session.id, 'generation', 'Removed turn failure', { createdAt: '2026-12-10T00:00:03.000Z' });
  const before = (await readAppHistory(db, session.id))!.messages;
  assert.ok(before[2].sources?.[0]);
  await rollbackAppMessage(session.id, before[2].sources[0]);
  const after = (await readAppHistory(db, session.id))!.messages;
  assert.equal(after[1].content, 'Retained answer', 'a different turn in the same generation is not a valid fallback owner');
  assert.equal(after.length, 2, 'the withdrawn failure must not reappear as a standalone card');
});
