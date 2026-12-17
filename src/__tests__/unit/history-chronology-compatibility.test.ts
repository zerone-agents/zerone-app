import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { foldEffectiveHistory } from '../../lib/session-store/history';
import { indexHistoryPage } from '../../lib/session-store/history-page-index';
import { readBranchSnapshot } from '../../lib/session-store/sqlite-store';
import { withSessionWrite } from '../../lib/session-store/origins';

const at = (second: number) => `2026-12-03T00:00:${String(second).padStart(2, '0')}.000Z`;

function setup(db: Database.Database) {
  initDb(db);
  withSessionWrite(db, changes => {
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','main')");
    db.exec("INSERT INTO sdk_session_bindings VALUES ('main','app','main')");
    changes.create('app', 'native');
  });
}

test('revised messages use their first event time across history indexing', async () => {
  const db = new Database(':memory:');
  try {
    setup(db);
    const store = createTestSessionStore(db);
    await store.commit('main', prepareOperation('main', { kind: 'checkpoint', expectedRevision: null, changeSet: {
      kind: 'checkpoint', branchId: 'b', newRecords: [
        { recordId: 'u1', message: { id: 'u', role: 'user', content: 'original question', timestamp: at(1) }, actor: { kind: 'main' } },
        { recordId: 'a', message: { id: 'a', role: 'assistant', content: 'answer', timestamp: at(2) }, actor: { kind: 'main' } },
      ],
    } }));
    await store.commit('main', prepareOperation('main', { kind: 'revise', expectedRevision: 1, changeSet: {
      kind: 'revise', branchId: 'b', messageId: 'u',
      newRecord: { recordId: 'u2', message: { id: 'u', role: 'user', content: 'revised question', timestamp: at(4) }, actor: { kind: 'app-op' } },
      contextUpdate: { segments: [{ kind: 'records', recordIds: ['u2', 'a'] }] },
    } }));
    const { branch, records } = readBranchSnapshot(store, 'main', 'b');
    const folded = foldEffectiveHistory(branch.records.map(id => records.get(id)!), branch.effective);
    assert.deepEqual(folded.map(record => [record.recordId, record.createdAt]), [['u2', at(1)], ['a', at(2)]]);
    assert.equal(folded[0].message.content, 'revised question');
    assert.equal(folded[0].message.timestamp, at(4), 'SDK record remains immutable; only display time is anchored');
    const indexed = indexHistoryPage(db, 'main', 'b');
    assert.deepEqual(indexed.groups.map(group => group.sources[0].recordId), ['u2', 'a']);
    assert.equal(indexed.timestamps.get('u2'), at(1));
  } finally { db.close(); }
});
