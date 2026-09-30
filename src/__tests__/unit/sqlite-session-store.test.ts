import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareOperation, planFork } from '@zerone-agent/agent-sdk/store';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { createTestSessionStore } from './helpers/session-store-fixture';

test('SQL transactions rollback failed application and reads cross connection boundaries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-store-'));
  const db = new Database(join(dir, 'test.db'));
  const other = new Database(join(dir, 'test.db'));
  for (const conn of [db, other]) conn.pragma('foreign_keys = ON');
  installSessionStoreSchema(db);
  const a = createTestSessionStore(db), b = createTestSessionStore(other);
  try {
    await a.commit('s', prepareOperation('s', { kind: 'register', ownership: { rootSessionId: 's' } }));
    assert.equal((await b.loadSession('s'))?.currentBranchId, '');
    const first = prepareOperation('s', { kind: 'checkpoint', expectedRevision: null, changeSet: {
      kind: 'checkpoint', branchId: 'b', newRecords: [{ recordId: 'r1', message: { id: 'm1', role: 'user', content: 'one' }, actor: { kind: 'main' } }],
    } });
    db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON sdk_operation_receipts BEGIN SELECT RAISE(ABORT,'fault'); END");
    await assert.rejects(a.commit('s', first), /fault/);
    assert.equal(db.prepare('SELECT count(*) FROM sdk_message_records').pluck().get(), 0);
    assert.deepEqual((await b.loadSession('s'))?.branches, []);
    assert.equal((await b.queryOperation('s', first.operationId)).status, 'not-committed');
    db.exec('DROP TRIGGER fail_receipt');
    await a.commit('s', first);
    assert.equal((await b.loadHistory('s', 'b')).records.length, 1);
    const read = await b.loadRecords('s', ['r1']);
    read[0]!.message.content = 'mutated';
    assert.equal((await a.loadRecords('s', ['r1']))[0]?.message.content, 'one');
    assert.deepEqual(await b.loadRecords('unrelated', ['r1']), [null]);
    const fork = await planFork(a, { sessionId: 's', branchId: 'b' }, 't', { rootSessionId: 't' });
    await a.commit('t', prepareOperation('t', fork));
    await a.deleteSession('s', prepareOperation('s', { kind: 'delete' }));
    assert.equal((await b.loadContext('t', 'b'))[0].content, 'one');
    assert.equal(await b.loadSession('s'), null);
  } finally { other.close(); db.close(); rmSync(dir, { recursive: true, force: true }); }
});
