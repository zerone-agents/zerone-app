import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getDb, closeDb } from '../../lib/db/connection';
import { createSession, updateSessionTitle, updateSessionModel, updateSessionStatus, purgeSessionDatabase, deleteSession, deleteAllSessions } from '../../lib/db/sessions';
import { readSyncState } from '../../lib/sync/v2/state';
import { withSyncChanges } from '../../lib/sync/v2/changes';
import { initDb } from '../../lib/db/migrations';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { createTestSessionStore } from './helpers/session-store-fixture';

test('new active sessions are native; legacy sessions stay pending and metadata changes coalesce', () => {
  const db = getDb();
  try {
    const legacy = createSession('legacy');
    assert.equal(readSyncState(db,legacy.id)?.origin,'pending');
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    const session = createSession('new');
    assert.equal(readSyncState(db,session.id)?.version,'1');
    assert.equal(readSyncState(db,session.id)?.origin,'native');
    assert.equal(readSyncState(db,session.id)?.deleted,false);
    withSyncChanges(db,()=> { updateSessionTitle(session.id,'renamed'); updateSessionModel(session.id,'model'); });
    assert.equal(readSyncState(db,session.id)?.version,'2');
    updateSessionTitle(session.id,'renamed');
    assert.equal(readSyncState(db,session.id)?.version,'2');
    updateSessionTitle(legacy.id,'still legacy');
    assert.equal(readSyncState(db,legacy.id)?.origin,'pending');
    db.prepare('UPDATE cloud_sync_sessions SET current_version=? WHERE app_session_id=?').run(BigInt('9223372036854775807'),session.id);
    assert.throws(()=>updateSessionStatus(session.id,'archived'),/version/i);
    assert.equal(db.prepare('SELECT status FROM chat_sessions WHERE id=?').pluck().get(session.id),'active');
  } finally { closeDb(); }
});

test('upgrade backfills pending; only committed import plus matched manifest can admit history', async () => {
  const db = getDb();
  try {
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('import-app','import-sdk')");
    initDb(db);
    assert.equal(readSyncState(db,'import-app')?.origin,'pending');
    assert.throws(()=>withSyncChanges(db,c=>c.completeImport('import-app')),/evidence/i);
    const prepared=prepareOperation('import-sdk',{kind:'import',expectedRevision:null,changeSet:{
      kind:'import',branchId:'b',newRecords:[],effective:[],context:{segments:[]},metadata:{},ownership:{rootSessionId:'import-sdk'},
    }});
    const store=createTestSessionStore(db);
    await store.commit('import-sdk',prepared);
    db.prepare("INSERT INTO sdk_imports VALUES ('import-app','import-sdk',?,'hash','{}','already-exists-unknown',NULL)").run(prepared.operationId);
    assert.throws(()=>withSyncChanges(db,c=>c.completeImport('import-app')),/evidence/i);
    const before=readSyncState(db,'import-app')!.version;
    assert.throws(()=>withSyncChanges(db,c=>{
      db.exec("UPDATE sdk_imports SET state='imported' WHERE app_session_id='import-app'");
      c.completeImport('import-app'); throw new Error('abort import activation');
    }),/abort/);
    assert.equal(readSyncState(db,'import-app')?.origin,'pending');
    withSyncChanges(db,c=>{
      db.exec("UPDATE sdk_imports SET state='imported' WHERE app_session_id='import-app'");
      c.completeImport('import-app');
    });
    assert.equal(readSyncState(db,'import-app')?.origin,'imported');
    assert.equal(readSyncState(db,'import-app')?.version,(BigInt(before)+BigInt(1)).toString());
    const admitted=readSyncState(db,'import-app');
    withSyncChanges(db,c=>c.completeImport('import-app'));
    assert.deepEqual(readSyncState(db,'import-app'),admitted);
  } finally { closeDb(); }
});

test('final database deletion retains one higher tombstone and rolls back on overflow', () => {
  const db = getDb();
  try {
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    const session = createSession('delete');
    const before = readSyncState(db,session.id)!;
    db.prepare('UPDATE cloud_sync_sessions SET current_version=? WHERE app_session_id=?').run(BigInt('9223372036854775807'),session.id);
    assert.throws(()=>purgeSessionDatabase(session.id),/version/i);
    assert.ok(db.prepare('SELECT 1 FROM chat_sessions WHERE id=?').get(session.id));
    db.prepare('UPDATE cloud_sync_sessions SET current_version=? WHERE app_session_id=?').run(BigInt(before.version),session.id);
    assert.equal(purgeSessionDatabase(session.id),true);
    assert.equal(readSyncState(db,session.id)?.version,'2');
    assert.equal(readSyncState(db,session.id)?.deleted,true);
    assert.equal(purgeSessionDatabase(session.id),false);
    assert.equal(readSyncState(db,session.id)?.version,'2');
  } finally { closeDb(); }
});

test('direct and bulk database delete cannot bypass SDK scope purge', async () => {
  const db=getDb();
  try {
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('live-app','live-sdk')");
    const store=createTestSessionStore(db);
    await store.commit('live-sdk',prepareOperation('live-sdk',{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:'b',newRecords:[]}}));
    for(const remove of [()=>deleteSession('live-app'),()=>deleteAllSessions(),()=>purgeSessionDatabase('live-app')]) {
      assert.throws(remove,/SDK.*purge/i);
      assert.ok(db.prepare("SELECT 1 FROM chat_sessions WHERE id='live-app'").get());
      assert.equal(readSyncState(db,'live-app')?.deleted,false);
    }
  } finally { closeDb(); }
});
