import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { createSQLiteSessionStore } from '../../lib/session-store/sqlite-store';
import { acquireRootLease, renewRootLease, releaseRootLease } from '../../lib/session-store/leases';
import { advanceRecyclingWatermark, getCommitUpperBound } from '../../lib/session-store/receipts';

test('expired root cannot renew or write, and old release cannot remove its replacement', async () => {
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');installSessionStoreSchema(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO sdk_session_bindings VALUES ('s','app','s')");
  let now=100;
  const store=createSQLiteSessionStore(db,{now:()=>now,authorization:'required',receiptRetentionMs:10});
  try {
    const a=acquireRootLease(db,'s','A',10,now);
    await store.commit('s',prepareOperation('s',{kind:'register',ownership:{rootSessionId:'s'}},{auth:a.auth}));
    now=111;
    assert.throws(()=>renewRootLease(db,a,10,now),/fencing/i);
    for(const kind of ['register','save-todos','delete'] as const){
      const p=prepareOperation('s',kind==='register'?{kind,ownership:{rootSessionId:'s'}}:kind==='save-todos'?{kind,todos:[]}:{kind},{auth:a.auth});
      await assert.rejects(kind==='save-todos'?store.saveTodos('s',p):kind==='delete'?store.deleteSession('s',p):store.commit('s',p),/fencing/i);
    }
    const b=acquireRootLease(db,'s','B',100,now);assert.ok(b.auth.epoch>a.auth.epoch);
    releaseRootLease(db,a);
    await assert.rejects(store.saveTodos('s',prepareOperation('s',{kind:'save-todos',todos:[]},{auth:a.auth})),/fencing/i);
    await store.saveTodos('s',prepareOperation('s',{kind:'save-todos',todos:[]},{auth:b.auth}));
    assert.throws(()=>advanceRecyclingWatermark(db,getCommitUpperBound(db)+1),/upper bound/);
  }finally{db.close();}
});
