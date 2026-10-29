import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation, type MessageRecord } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { projectHistory, readHistoryPage } from '../../lib/session-store/history';
import { writeAnnotation, readAnnotation } from '../../lib/session-store/annotations';
import { rebuildHistorySearch, searchHistory } from '../../lib/session-store/search';

function record(id: string, role: 'user' | 'assistant', kind: 'message' | 'summary' = 'message'): MessageRecord {
  return { recordId: id, messageId: `m-${id}`, message: { id: `m-${id}`, role, content: `text ${id}` }, kind, actor: { kind: 'main' }, createdAt: '2026-10-08T00:00:00Z' };
}

test('history aggregates assistant/tool output with all identities and never presents summary as a user message', () => {
  const a = record('a', 'assistant');
  const tool = { ...record('t', 'user'), message: { id: 'm-t', role: 'user' as const, content: [{ type: 'tool_result' as const, tool_use_id: 'tool', content: 'result' }] } };
  const b = record('b', 'assistant');
  const summary = record('s', 'user', 'summary');
  const items = projectHistory('sdk', 'branch', [a, tool, b, summary, record('u', 'user')]);
  assert.equal(items.length, 3);
  assert.deepEqual(items[0].sources.map(source => source.recordId), ['a', 't', 'b']);
  assert.deepEqual(items[0].blocks, [a.message.content, tool.message.content, b.message.content]);
  assert.equal(items[1].kind, 'compact');
  assert.deepEqual(items[1].sources, [{ sessionId: 'sdk', branchId: 'branch', messageId: 'm-s', recordId: 's' }]);
  const revised=projectHistory('sdk','branch',[a,tool,{...b,recordId:'b-v2'}]);
  assert.notEqual(revised[0].id,items[0].id,'aggregate identity must change if any represented version changes');
});

test('history cursors bind revision; annotations reject cross-session records and cannot carry body', async () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON'); initDb(db);
  const store = createTestSessionStore(db);
  try {
    for (const sid of ['first', 'second']) await store.commit(sid, prepareOperation(sid, { kind: 'checkpoint', expectedRevision: null, changeSet: { kind: 'checkpoint', branchId: 'b', newRecords: [1, 2].map(n => ({ ...record(`${sid}-${n}`, 'user'), recordId: `${sid}-${n}` })) } }));
    const page = await readHistoryPage(store, 'first', { branchId: 'b', limit: 1 });
    assert.ok(page.nextCursor);
    const identity = { sessionId: 'first', branchId: 'b', messageId: 'm-first-1', recordId: 'first-1' };
    const before = db.prepare('SELECT * FROM sdk_message_records').all();
    writeAnnotation(db, 'first', identity, { feedback: 'positive', durationMs: 123 });
    assert.equal(readAnnotation(db, 'first', identity)?.feedback, 'positive');
    assert.throws(() => writeAnnotation(db, 'second', identity, { feedback: 'negative' }), /scope|identity/);
    assert.throws(() => writeAnnotation(db, 'first', { ...identity, recordId: 'second-1' }, { hidden: true }), /identity/);
    assert.throws(() => writeAnnotation(db, 'first', identity, JSON.parse('{"content":"replacement"}')), /attribute/);
    assert.deepEqual(db.prepare('SELECT * FROM sdk_message_records').all(), before);
    await store.commit('first', prepareOperation('first', { kind: 'append', expectedRevision: 1, changeSet: { kind: 'append', branchId: 'b', newRecords: [record('new', 'user')], contextAppend: true } }));
    await assert.rejects(readHistoryPage(store, 'first', { branchId: 'b', cursor: page.nextCursor }), /cursor|reload/);
  } finally { db.close(); }
});

test('search index is rebuildable from SDK records and excludes other scopes', async () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON'); initDb(db);
  db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('first','first')");
  const store = createTestSessionStore(db);
  try {
    await store.commit('first', prepareOperation('first', { kind: 'checkpoint', expectedRevision: null, changeSet: { kind: 'checkpoint', branchId: 'b', newRecords: [record('needle', 'user')] } }));
    rebuildHistorySearch(db);
    const result = searchHistory(db, 'first', 'needle');
    assert.equal(result.length, 1);
    assert.equal(result[0].identity.recordId, 'needle');
    assert.deepEqual(searchHistory(db, 'second', 'needle'), []);
    db.exec('DELETE FROM sdk_history_search');
    rebuildHistorySearch(db);
    assert.deepEqual(searchHistory(db, 'first', 'needle'), result);
  } finally { db.close(); }
});

test('live and rebuilt search indexes contain text blocks but not tool or thinking payloads', async () => {
  const db = new Database(':memory:'); initDb(db);
  db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('first','first')");
  const store = createTestSessionStore(db);
  try {
    const message = record('blocks', 'assistant');
    message.message.content = [
      { type: 'text', text: 'visibleword' },
      { type: 'thinking', thinking: 'privateword' },
      { type: 'tool_use', id: 'tool', name: 'Read', input: { path: 'parameterword' } },
    ];
    const encoded = record('encoded-blocks', 'assistant');
    encoded.message.content = JSON.stringify(message.message.content);
    await store.commit('first', prepareOperation('first', { kind: 'checkpoint', expectedRevision: null, changeSet: { kind: 'checkpoint', branchId: 'b', newRecords: [message, encoded] } }));
    for (const rebuild of [false, true]) {
      if (rebuild) rebuildHistorySearch(db);
      assert.equal(searchHistory(db, 'first', 'visibleword').length, 2);
      assert.deepEqual(searchHistory(db, 'first', 'privateword'), []);
      assert.deepEqual(searchHistory(db, 'first', 'parameterword'), []);
    }
    // Reopen an existing development database with the original raw-JSON index.
    db.exec(`DROP TRIGGER sdk_history_search_text_v2_insert;
      CREATE TRIGGER sdk_history_search_insert AFTER INSERT ON sdk_message_records
      BEGIN INSERT INTO sdk_history_search(record_id,content) VALUES(new.record_id,json_extract(new.message_json,'$.content')); END;
      DELETE FROM sdk_history_search;
      INSERT INTO sdk_history_search(record_id,content) SELECT record_id,json_extract(message_json,'$.content') FROM sdk_message_records;`);
    assert.equal(searchHistory(db, 'first', 'parameterword').length, 2);
    installSessionStoreSchema(db);
    assert.deepEqual(searchHistory(db, 'first', 'parameterword'), []);
    assert.equal(searchHistory(db, 'first', 'visibleword').length, 2);
  } finally { db.close(); }
});
