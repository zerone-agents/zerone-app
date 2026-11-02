import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { createOperationJournal } from '../../lib/session-store/journal';
import { purgeSDKScope } from '../../lib/session-store/purge';
import { lookupReceipt } from '../../lib/session-store/receipts';
import { createTestSessionStore } from './helpers/session-store-fixture';

test('purge resumes its original journaled root delete after reopening the database', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'purge-resume-'));
  const path = join(directory, 'chat.db');
  let db = new Database(path);
  try {
    initDb(db);
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','root'); INSERT INTO sdk_session_bindings VALUES ('root','app','root')");
    await createTestSessionStore(db).commit('root', prepareOperation('root', {kind:'register', ownership:{rootSessionId:'root'}}));
    db.prepare('INSERT INTO sdk_deleted_scopes VALUES (?,?)').run('app', Date.now());
    const prepared = prepareOperation('root', {kind:'delete', cascadeOwned:true});
    await createOperationJournal(db).persist(prepared);
    db.close();
    db = new Database(path);
    await purgeSDKScope(db, 'app');
    const result = lookupReceipt(db, 'root', prepared.operationId);
    assert.equal(result.status, 'committed');
    if (result.status === 'committed') assert.equal(result.receipt.fingerprint, prepared.fingerprint);
    assert.ok(db.prepare("SELECT deleted_at FROM sdk_sessions WHERE session_id='root'").pluck().get());
    await purgeSDKScope(db, 'app');
    assert.equal(db.prepare("SELECT count(*) FROM sdk_operation_journal WHERE session_id='root'").pluck().get(), 1);
  } finally { db.close(); rmSync(directory, {recursive:true, force:true}); }
});
