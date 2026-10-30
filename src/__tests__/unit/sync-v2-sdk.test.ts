import assert from 'node:assert/strict';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { readSyncState } from '../../lib/sync/v2/state';

test('main SDK commit versions with its receipt; retries, todos and background do not', async () => {
  const db = new Database(':memory:');
  try {
    initDb(db);
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','main')");
    const store = createTestSessionStore(db);
    const first = prepareOperation('main',{kind:'checkpoint',expectedRevision:null,changeSet:{
      kind:'checkpoint',branchId:'b',newRecords:[{recordId:'r',message:{id:'m',role:'user',content:'one'},actor:{kind:'main'}}],
    }});
    await store.commit('main',first);
    assert.equal(readSyncState(db,'app')?.version,'1');
    await store.commit('main',first);
    await store.saveTodos('main',prepareOperation('main',{kind:'save-todos',todos:[]}));
    await store.commit('background',prepareOperation('background',{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:'b',newRecords:[]}}));
    assert.equal(readSyncState(db,'app')?.version,'1');
    const append = prepareOperation('main',{kind:'append',expectedRevision:1,changeSet:{
      kind:'append',branchId:'b',contextAppend:true,newRecords:[{recordId:'r2',message:{id:'m2',role:'assistant',content:'two'},actor:{kind:'main'}}],
    }});
    db.prepare('UPDATE cloud_sync_sessions SET current_version=?').run(BigInt('9223372036854775807'));
    await assert.rejects(store.commit('main',append),/version/i);
    assert.equal((await store.loadSession('main'))?.revision,1);
    assert.equal(db.prepare("SELECT 1 FROM sdk_message_records WHERE record_id='r2'").get(),undefined);
    db.exec('UPDATE cloud_sync_sessions SET current_version=1');
    await store.commit('main',append);
    assert.equal(readSyncState(db,'app')?.version,'2');
  } finally { db.close(); }
});
