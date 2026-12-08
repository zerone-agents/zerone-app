import assert from 'node:assert/strict';
import test from 'node:test';
import { getDb, closeDb, createSession, StreamGenerationStore } from '../../lib/db';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { finalizeGeneration } from '../../lib/session-store/generation';
import { readAppHistory } from '../../lib/session-store/app-history';
import { forkAppSession } from '../../lib/session-store/app-fork';
import { appendAppMessage, rollbackAppMessage } from '../../lib/session-store/app-operations';
import { purgeSDKScope } from '../../lib/session-store/purge';
import Database from 'better-sqlite3';
import { prepareOperation, type MessageRecord } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { projectAppRecords, projectRecordSnapshot } from '../../lib/session-store/app-history';
import { writeAnnotation } from '../../lib/session-store/annotations';

test('multiple automatic summaries retain their exact positions even before the first assistant text', () => {
  const record = (id: string, role: 'user' | 'assistant', kind: 'message' | 'summary' = 'message'): MessageRecord => ({
    recordId: id, messageId: id, kind, actor: { kind: 'main' }, createdAt: '2026-12-08T00:00:00Z',
    message: { id, role, content: id },
  });
  const records = [record('u', 'user'), record('s1', 'user', 'summary'), record('a', 'assistant'),
    record('s2', 'user', 'summary'), record('z', 'assistant'), record('next-user', 'user')];
  const untouched = structuredClone(records);
  const projected = projectRecordSnapshot('app', 'sdk', 'b', records, new Map(), new Set(['s1', 's2']), new Set(['s1', 's2']));
  assert.deepEqual(projected.map(message => message.role), ['user', 'assistant', 'user']);
  assert.deepEqual(JSON.parse(projected[1].content), [
    { type: 'compact', phase: 'end', compacted: true, summary: 's1' },
    { type: 'text', text: 'a' },
    { type: 'compact', phase: 'end', compacted: true, summary: 's2' },
    { type: 'text', text: 'z' },
  ]);
  assert.deepEqual(projected[1].sources.map(source => source.recordId), ['s1', 'a', 's2', 'z']);
  assert.deepEqual(projected[1].forkSource, projected[1].sources.at(-1));
  assert.deepEqual(records, untouched, 'display grouping must never mutate SDK content');
});

test('a manual generation containing a user command and summary is not classified as automatic', async t => {
  const db = new Database(':memory:'); initDb(db); t.after(() => db.close());
  db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','sdk')");
  db.exec("INSERT INTO sdk_session_bindings VALUES ('sdk','app','sdk')");
  const store = createTestSessionStore(db);
  await store.commit('sdk', prepareOperation('sdk', { kind: 'checkpoint', expectedRevision: null, changeSet: {
    kind: 'checkpoint', branchId: 'b', newRecords: [
      { recordId: 'a', actor: { kind: 'main' }, message: { id: 'a', role: 'assistant', content: 'Earlier work' } },
      { recordId: 'command', actor: { kind: 'app-op' }, message: { id: 'command', role: 'user', content: 'Compress context(/compact)' } },
    ],
  } }));
  const summary = { summaryRecordId: 's', covers: { branchId: 'b', recordIds: ['a'] } };
  await store.commit('sdk', prepareOperation('sdk', { kind: 'compact', expectedRevision: 1, changeSet: {
    kind: 'compact', branchId: 'b', newRecords: [
      { recordId: 's', kind: 'summary', actor: { kind: 'sdk' }, message: { id: 's', role: 'user', content: 'Manual summary' } },
    ], summary, context: { segments: [{ kind: 'summary', ...summary }] },
  } }));
  for (const [ordinal, id] of ['command', 's'].entries()) {
    db.prepare('INSERT INTO sdk_generation_records VALUES (?,?,?,?,?,?)').run('app', 'manual', ordinal, 'sdk', 'b', id);
  }
  writeAnnotation(db, 'app', { sessionId: 'sdk', branchId: 'b', messageId: 'command', recordId: 'command' }, { hidden: true });
  const records = (await store.loadHistory('sdk', 'b', { includeSuperseded: true })).records;
  const projected = projectAppRecords(db, 'app', 'sdk', 'b', records);
  assert.equal(projected.length, 2, 'manual summary must not merge into earlier work even if its UI command is hidden');
  assert.equal(projected[0].content, 'Earlier work');
  assert.deepEqual(projected[0].forkSource, projected[0].sources.at(-1), 'ordinary messages keep their existing fork target');
  assert.equal(projected[1].forkSource, null, 'a standalone summary is not a legal SDK fork target');
  assert.deepEqual(JSON.parse(projected[1].content), [{ type: 'compact', phase: 'end', compacted: true, summary: 'Manual summary' }]);
});

test('an automatic summary at an interrupted work group tail forks at its last normal message', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session = createSession('Interrupted compact fork');
  const generationId = 'interrupted-compact-fork';
  const lifecycle = new StreamGenerationStore(db);
  lifecycle.registerStreamGeneration(session.id, generationId, Date.now());
  const runtime = await createAppSessionRuntime(session.id, generationId);
  const sid = runtime.agentOptions.sessionId!;
  try {
    await runtime.run(async () => {
      await runtime.coordinator.execute(sid, { kind: 'checkpoint', expectedRevision: null, changeSet: {
        kind: 'checkpoint', branchId: 'b', newRecords: [
          { recordId: 'interrupted-u', actor: { kind: 'main' }, message: { id: 'interrupted-u', role: 'user', content: 'Question', timestamp: '2026-12-08T00:00:00Z' } },
          { recordId: 'interrupted-a', actor: { kind: 'main' }, message: { id: 'interrupted-a', role: 'assistant', content: 'Working', timestamp: '2026-12-08T00:00:01Z' } },
        ],
      } });
      const summary = { summaryRecordId: 'interrupted-s', covers: { branchId: 'b', recordIds: ['interrupted-u', 'interrupted-a'] } };
      await runtime.coordinator.execute(sid, { kind: 'compact', expectedRevision: 1, changeSet: {
        kind: 'compact', branchId: 'b', newRecords: [
          { recordId: 'interrupted-s', kind: 'summary', actor: { kind: 'sdk' }, message: { id: 'interrupted-s', role: 'user', content: 'Summary', timestamp: '2026-12-08T00:00:02Z' } },
        ], summary, context: { segments: [{ kind: 'summary', ...summary }] },
      } });
    });
    // Cancellation or a provider error can leave the successful compact as the
    // last persisted source, with no final assistant message afterward.
    lifecycle.markGenerationTerminal(session.id, generationId, 1);
    await runtime.close();
    finalizeGeneration(db, { appSessionId: session.id, generationId });
    const original = (await readAppHistory(db, session.id))!.messages;
    assert.equal(original.length, 2);
    const work = original[1];
    assert.equal(work.sources!.at(-1)!.recordId, 'interrupted-s', 'preserve the complete ordered source inventory');
    assert.equal(work.forkSource?.recordId, 'interrupted-a');
    assert.ok(work.forkSource);
    const { newSessionId } = await forkAppSession(session.id, work.forkSource);
    const forked = (await readAppHistory(db, newSessionId))!.messages;
    assert.equal(forked.at(-1)!.content, 'Working');
  } finally {
    await runtime.close();
    closeDb();
  }
});

test('fork keeps automatic compact grouped after source deletion, repeated rollback and reopening', async () => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session = createSession('Inline compact fork');
  const generationId = 'auto-compact-fork';
  const lifecycle = new StreamGenerationStore(db);
  lifecycle.registerStreamGeneration(session.id, generationId, Date.now());
  const runtime = await createAppSessionRuntime(session.id, generationId);
  const sid = runtime.agentOptions.sessionId!;
  try {
    await runtime.run(async () => {
      await runtime.coordinator.execute(sid, { kind: 'checkpoint', expectedRevision: null, changeSet: {
        kind: 'checkpoint', branchId: 'b', newRecords: [
          { recordId: 'u', actor: { kind: 'main' }, message: { id: 'u', role: 'user', content: 'Question', timestamp: '2026-12-08T00:00:00Z' } },
          { recordId: 'a', actor: { kind: 'main' }, message: { id: 'a', role: 'assistant', content: 'Working', timestamp: '2026-12-08T00:00:01Z' } },
        ],
      } });
      const summary = { summaryRecordId: 's', covers: { branchId: 'b', recordIds: ['u', 'a'] } };
      await runtime.coordinator.execute(sid, { kind: 'compact', expectedRevision: (await runtime.store.loadSession(sid))!.revision, changeSet: {
        kind: 'compact', branchId: 'b', newRecords: [
          { recordId: 's', kind: 'summary', actor: { kind: 'sdk' }, message: { id: 's', role: 'user', content: 'Summary', timestamp: '2026-12-08T00:00:02Z' } },
        ], summary, context: { segments: [{ kind: 'summary', ...summary }] },
      } });
      await runtime.coordinator.execute(sid, { kind: 'checkpoint', expectedRevision: (await runtime.store.loadSession(sid))!.revision, changeSet: {
        kind: 'checkpoint', branchId: 'b', newRecords: [
          { recordId: 'z', actor: { kind: 'main' }, message: { id: 'z', role: 'assistant', content: 'Final', timestamp: '2026-12-08T00:00:03Z' } },
        ],
      } });
    });
    lifecycle.markGenerationTerminal(session.id, generationId, 1);
    await runtime.close();
    finalizeGeneration(db, { appSessionId: session.id, generationId });
    const original = (await readAppHistory(db, session.id))!.messages;
    assert.equal(original.length, 2);
    const { newSessionId } = await forkAppSession(session.id, { sessionId: sid, branchId: 'b', messageId: 'z', recordId: 'z' });
    const forked = (await readAppHistory(db, newSessionId))!.messages;
    assert.equal(forked.length, 2, 'shared fork records retain automatic compact grouping');
    assert.deepEqual(forked.map(message => message.content), original.map(message => message.content));
    await purgeSDKScope(db, session.id);
    const afterDelete = (await readAppHistory(db, newSessionId))!.messages;
    assert.deepEqual(afterDelete, forked, 'source deletion must not change the fork display grouping');
    for (let attempt = 0; attempt < 2; attempt++) {
      const added = await appendAppMessage(newSessionId, 'user', `Later question ${attempt}`);
      await appendAppMessage(newSessionId, 'assistant', `Later answer ${attempt}`);
      const rolledBack = await rollbackAppMessage(newSessionId, added.sources[0]);
      assert.equal(rolledBack.deletedCount, 2);
      const restored = (await readAppHistory(getDb(), newSessionId))!.messages;
      assert.equal(restored.length, 2, 'rollback must not split the preserved automatic compaction out of its work group');
      assert.deepEqual(restored.map(message => message.content), afterDelete.map(message => message.content));
      assert.notEqual(restored[1].sources![0].branchId, added.sources[0].branchId);
      closeDb();
      const reopened = (await readAppHistory(getDb(), newSessionId))!.messages;
      assert.deepEqual(reopened, restored, 'the new branch retains its grouping after reopening SQLite');
    }
  } finally {
    await runtime.close();
    closeDb();
  }
});
