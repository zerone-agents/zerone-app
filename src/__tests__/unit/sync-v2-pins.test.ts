import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { withSyncChanges } from '../../lib/sync/v2/changes';

test('pending pins survive SDK deletion; final tombstone cancels body and collects unreferenced records atomically',async()=>{
  const db=new Database(':memory:'); db.pragma('foreign_keys=ON'); initDb(db);
  try {
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','sdk')");
    const store=createTestSessionStore(db);
    await store.commit('sdk',prepareOperation('sdk',{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:'b',newRecords:[{recordId:'r',message:{id:'m',role:'user',content:'private'},actor:{kind:'main'}}]}}));
    await store.commit('sdk',prepareOperation('sdk',{kind:'append',expectedRevision:1,changeSet:{kind:'append',branchId:'b',contextAppend:true,newRecords:[{recordId:'shared',message:{id:'shared-m',role:'user',content:'shared'},actor:{kind:'main'}}]}}));
    await store.commit('other',prepareOperation('other',{kind:'fork',expectedRevision:null,changeSet:{kind:'fork',newSessionId:'other',source:{sessionId:'sdk',branchId:'b'},sourceRevision:2,records:['shared'],effective:['shared'],context:{segments:[{kind:'records',recordIds:['shared']}]},metadata:{},ownership:{rootSessionId:'other'}}}));
    db.exec(`INSERT INTO cloud_sync_targets(target_key,server_identity,origin,tenant_id,user_id) VALUES ('t','s','https://hub','tenant','user');
      INSERT INTO cloud_sync_bindings(target_key,app_session_id) VALUES ('t','app');
      INSERT INTO cloud_sync_outbox(snapshot_id,target_key,app_session_id,version,kind,digest,projection_version,frozen_json,state)
      VALUES ('snapshot','t','app',1,'replace','${'a'.repeat(64)}',1,'{"title":"private"}','pending');
      INSERT INTO cloud_sync_outbox_records VALUES ('snapshot',0,'r');
      INSERT INTO cloud_sync_outbox_records VALUES ('snapshot',1,'shared');`);
    await store.deleteSession('sdk',prepareOperation('sdk',{kind:'delete',cascadeOwned:true}));
    assert.ok(db.prepare("SELECT 1 FROM sdk_message_records WHERE record_id='r'").get());
    assert.throws(()=>withSyncChanges(db,c=>{c.remove('app');throw new Error('abort');}),/abort/);
    assert.equal(db.prepare('SELECT state FROM cloud_sync_outbox').pluck().get(),'pending');
    db.prepare('UPDATE cloud_sync_sessions SET current_version=?').run(BigInt('9223372036854775807'));
    assert.throws(()=>withSyncChanges(db,c=>c.remove('app')),/version/i);
    assert.equal(db.prepare('SELECT state FROM cloud_sync_outbox').pluck().get(),'pending');
    assert.equal(db.prepare('SELECT COUNT(*) FROM cloud_sync_outbox_records').pluck().get(),2);
    db.exec('UPDATE cloud_sync_sessions SET current_version=2');
    withSyncChanges(db,c=>{db.exec("DELETE FROM chat_sessions WHERE id='app'");c.remove('app');});
    assert.deepEqual(db.prepare('SELECT state,frozen_json,digest FROM cloud_sync_outbox').get(),{state:'cancelled',frozen_json:null,digest:'a'.repeat(64)});
    assert.equal(db.prepare('SELECT COUNT(*) FROM cloud_sync_outbox_records').pluck().get(),0);
    assert.equal(db.prepare("SELECT 1 FROM sdk_message_records WHERE record_id='r'").get(),undefined);
    assert.ok(db.prepare("SELECT 1 FROM sdk_message_records WHERE record_id='shared'").get());
    assert.equal(db.prepare('SELECT deleted FROM cloud_sync_sessions').pluck().get(),1);
    assert.throws(()=>db.exec("INSERT INTO cloud_sync_outbox_records VALUES ('snapshot',0,'shared')"),/cancelled|inactive/i);
    assert.throws(()=>db.exec(`INSERT INTO cloud_sync_outbox(snapshot_id,target_key,app_session_id,version,kind,digest,projection_version,frozen_json,state)
      VALUES ('late','t','app',4,'replace','${'b'.repeat(64)}',1,'{}','pending')`),/deleted|deleting/i);
  } finally { db.close(); }
});
