import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDb } from '../../lib/db/migrations';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { finalizeGeneration } from '../../lib/session-store/generation';
import { readAppHistory, readGenerationMessages, HistoryReloadRequired } from '../../lib/session-store/app-history';
import { recordCompactFailure, recordSessionError } from '../../lib/session-store/events';
import { writeAnnotation } from '../../lib/session-store/annotations';
import type { Message } from '../../types';
import { registerNativeFixtureSessions } from './native-session-fixture';

async function fixture(manual = false, databasePath = ':memory:', answer = 'Before') {
  const db = new Database(databasePath); initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('app')");
  registerNativeFixtureSessions(db);
  const lifecycle = new StreamGenerationStore(db);
  lifecycle.registerStreamGeneration('app', 'generation', Date.now());
  const runtime = await createAppSessionRuntime('app', 'generation', { db });
  const sid = runtime.agentOptions.sessionId!;
  const timestamp = (seconds: number) => `2026-12-10T00:00:0${seconds}.000Z`;
  const records = [
    { recordId: 'u', actor: { kind: 'main' as const }, message: { id: manual ? 'compact-command:request' : 'u', role: 'user' as const, content: 'Question', timestamp: timestamp(0) } },
    { recordId: 'a', actor: { kind: 'main' as const }, message: { id: 'a', role: 'assistant' as const, content: answer, timestamp: timestamp(1) } },
    { recordId: 'z', actor: { kind: 'main' as const }, message: { id: 'z', role: 'assistant' as const, content: 'After', timestamp: timestamp(3) } },
  ];
  await runtime.run(() => runtime.coordinator.execute(sid, { kind: 'checkpoint', expectedRevision: null,
    changeSet: { kind: 'checkpoint', branchId: 'b', newRecords: records } }));
  await runtime.close();
  lifecycle.markGenerationTerminal('app', 'generation', 10);
  finalizeGeneration(db, { appSessionId: 'app', generationId: 'generation' });
  const proof = lifecycle.readPersistedGeneration('app', 'generation')!.proof;
  const fail = (at = 2, generation = 'generation') => {
    recordCompactFailure(db, 'app', generation, 'provider 400');
    db.prepare("UPDATE session_runtime_events SET created_at=? WHERE kind='compact-failed' AND generation_id=?").run(timestamp(at), generation);
    return db.prepare("SELECT id FROM session_runtime_events WHERE kind='compact-failed' AND generation_id=?").pluck().get(generation) as string;
  };
  return { db, sid, fail, proof };
}

test('failed automatic compact is interleaved inside one work group in history, pages and generation handoff', async t => {
  const { db, sid, fail, proof } = await fixture(); t.after(() => db.close());
  const original = db.prepare('SELECT * FROM sdk_message_records ORDER BY record_id').all();
  const eventId = fail();
  const history = (await readAppHistory(db, 'app'))!;
  assert.equal(history.messages.length, 2, 'one user row and one work group, not a separate failed work area');
  const work = history.messages[1];
  assert.deepEqual(JSON.parse(work.content), [
    { type: 'text', text: 'Before' }, { type: 'compact', phase: 'failed', error: 'provider 400' }, { type: 'text', text: 'After' },
  ]);
  assert.deepEqual(work.sources?.map(source => source.recordId), ['a', 'z']);
  assert.equal(work.forkSource?.recordId, 'z');
  assert.deepEqual(work.runtimeEventIds, [eventId]);
  const generation = readGenerationMessages(db, 'app', 'generation', proof.commitToken);
  assert.equal(generation.status, 200);
  assert.deepEqual(generation.body.messages, history.messages);
  assert.deepEqual((await readAppHistory(db, 'app', { around: eventId, limit: 1 }))?.messages, [work]);
  assert.deepEqual((await readAppHistory(db, 'app', { around: work.id, limit: 1 }))?.messages, [work]);
  const page = (await readAppHistory(db, 'app', { limit: 1 }))!;
  assert.deepEqual(page.messages, [work]);
  const previous = (await readAppHistory(db, 'app', { limit: 1, cursor: page.nextCursor }))!;
  assert.deepEqual([...previous.messages, ...page.messages], history.messages);
  assert.deepEqual(db.prepare('SELECT * FROM sdk_message_records ORDER BY record_id').all(), original, 'runtime UI metadata never changes SDK records');
  assert.ok(sid);
});

for (const text of ['[]', '[{"type":"text","text":"literal JSON"}]']) {
  test(`interleaving a failure preserves literal SDK string ${text}`, async t => {
    const { db, fail } = await fixture(false, ':memory:', text); t.after(() => db.close()); fail();
    const messages=(await readAppHistory(db,'app'))!.messages;
    assert.deepEqual(JSON.parse(messages[1].content), [
      {type:'text',text}, {type:'compact',phase:'failed',error:'provider 400'}, {type:'text',text:'After'},
    ]);
  });
}

test('all failure attempts and their positions survive SQLite reopen and generation handoff', async t => {
  const directory=mkdtempSync(path.join(os.tmpdir(),'compact-failures-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const filename=path.join(directory,'history.db');
  const {db,fail,proof}=await fixture(false,filename);
  fail();
  recordCompactFailure(db,'app','generation','second failure',{attempt:1,createdAt:'2026-12-10T00:00:04.000Z'});
  const expected=(await readAppHistory(db,'app'))!.messages;
  assert.equal(expected.length,2);
  assert.deepEqual(expected[1].sourceBlockOffsets,[0,2]);
  assert.deepEqual(JSON.parse(expected[1].content),[
    {type:'text',text:'Before'}, {type:'compact',phase:'failed',error:'provider 400'},
    {type:'text',text:'After'}, {type:'compact',phase:'failed',error:'second failure'},
  ]);
  db.close();
  const reopened=new Database(filename);t.after(()=>reopened.close());
  assert.deepEqual((await readAppHistory(reopened,'app'))!.messages,expected);
  assert.deepEqual(readGenerationMessages(reopened,'app','generation',proof.commitToken).body.messages,expected);
});

for (const [time, position] of [[0, 0], [4, 2]] as const) {
  test(`automatic failure at time ${time} stays at the work group ${position === 0 ? 'start' : 'end'}`, async t => {
    const { db, fail } = await fixture(); t.after(() => db.close()); fail(time);
    const history = (await readAppHistory(db, 'app'))!;
    assert.equal(history.messages.length, 2);
    const blocks = JSON.parse(history.messages[1].content) as { type: string }[];
    assert.equal(blocks[position].type, 'compact');
  });
}

test('manual, orphan and ordinary error events remain separate', async t => {
  const { db, sid, fail } = await fixture(true); t.after(() => db.close());
  writeAnnotation(db, 'app', { sessionId: sid, branchId: 'b', recordId: 'u', messageId: 'compact-command:request' }, { hidden: true });
  const manual = fail();
  const orphan = fail(4, 'other-generation');
  const error = recordSessionError(db, 'app', 'generation', 'ordinary provider failure');
  const history = (await readAppHistory(db, 'app'))!;
  assert.equal(history.messages.length, 4);
  assert.deepEqual(history.messages.slice(1).map(message => message.id), [manual, orphan, error.id]);
  assert.equal(history.messages.at(-1)?.role, 'error');
});

test('adding an inline failure invalidates pagination even though SDK transcript revision is unchanged', async t => {
  const { db, fail } = await fixture(); t.after(() => db.close());
  const old = (await readAppHistory(db, 'app', { limit: 1 }))!;
  assert.ok(old.nextCursor); fail();
  await assert.rejects(readAppHistory(db, 'app', { cursor: old.nextCursor }), HistoryReloadRequired);
});

test('a failure cannot attach to hidden assistant records or another branch', async t => {
  const { db, sid, fail } = await fixture(); t.after(() => db.close()); const id = fail();
  for (const recordId of ['a', 'z']) writeAnnotation(db, 'app', { sessionId: sid, branchId: 'b', messageId: recordId, recordId }, { hidden: true });
  let messages: Message[] = (await readAppHistory(db, 'app'))!.messages;
  assert.deepEqual(messages.map(message => message.id), ['u', id]);
  for (const recordId of ['a', 'z']) writeAnnotation(db, 'app', { sessionId: sid, branchId: 'b', messageId: recordId, recordId }, { hidden: false });
  db.prepare("UPDATE sdk_generation_records SET branch_id='unrelated' WHERE record_id IN ('a','z')").run();
  messages = (await readAppHistory(db, 'app'))!.messages;
  assert.equal(messages.at(-1)?.id, id);
});
