import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { createSQLiteSessionStore } from '../../lib/session-store/sqlite-store';
import { acquireRootLease, releaseRootLease } from '../../lib/session-store/leases';
import { prepareForkAt, bindForkAttempt } from '../../lib/session-store/fork';

test('point fork rebuilds compressed prefix and requires two independent fixed grants',async()=>{
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');installSessionStoreSchema(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO sdk_session_bindings VALUES ('s','app','s'),('t','target','t')");
  const now=100,store=createSQLiteSessionStore(db,{now:()=>now,authorization:'required',receiptRetentionMs:Infinity});
  try{
    const source=acquireRootLease(db,'s','source',1000,() => now);
    const old=acquireRootLease(db,'t','old',1000,() => now);releaseRootLease(db,old);
    const target=acquireRootLease(db,'t','target',1000,() => now);
    await store.commit('s',prepareOperation('s',{kind:'compact',expectedRevision:null,changeSet:{kind:'compact',branchId:'b',
      newRecords:[...['A','B','C'].map(id=>({recordId:id,message:{id,role:'user' as const,content:id},actor:{kind:'main' as const}})),{recordId:'summary',message:{id:'sum',role:'assistant',content:'A B C'},actor:{kind:'sdk'},kind:'summary'}],
      summary:{summaryRecordId:'summary',covers:{branchId:'b',recordIds:['A','B','C']}},
      context:{segments:[{kind:'summary',summaryRecordId:'summary',covers:{branchId:'b',recordIds:['A','B','C']}}]},
    }},{auth:source.auth}));
    const before=await store.loadSession('s');
    const p=await prepareForkAt(store,'s','b','B',{appSessionId:'target',sessionId:'t',rootSessionId:'t'});
    await assert.rejects(store.commit('t',p,{auth:target.auth}),/dual authorization/);
    const attempt={attemptId:'one',operationId:p.operationId,fingerprint:p.fingerprint,sourceSessionId:'s',source:structuredClone(source),targetSessionId:'t',target:structuredClone(target)};
    const bound=bindForkAttempt(store,attempt);
    assert.equal(db.prepare('SELECT count(*) FROM sdk_fork_attempts').pluck().get(),1);
    attempt.source.auth.ownerId='changed outside';
    await bound.commit('t',p,{auth:target.auth});
    assert.deepEqual((await store.loadHistory('t','b')).records.map(r=>r.messageId),['A','B']);
    assert.deepEqual((await store.loadContext('t','b')).map(m=>m.content),['A','B']);
    assert.deepEqual(await store.loadSession('s'),before);
    assert.notEqual(source.auth.epoch,target.auth.epoch);
    db.exec("INSERT INTO sdk_session_bindings VALUES ('t2','target2','t2')");
    const target2=acquireRootLease(db,'t2','target2',1000,() => now);
    const p2=await prepareForkAt(store,'s','b','B',{appSessionId:'target2',sessionId:'t2',rootSessionId:'t2'});
    const stale=bindForkAttempt(store,{attemptId:'old-source',operationId:p2.operationId,fingerprint:p2.fingerprint,sourceSessionId:'s',source,targetSessionId:'t2',target:target2});
    releaseRootLease(db,source);
    const newSource=acquireRootLease(db,'s','new-source',1000,() => now);
    await assert.rejects(stale.commit('t2',p2,{auth:target2.auth}),/fencing/i);
    assert.equal(await store.loadSession('t2'),null);
    const fresh=bindForkAttempt(store,{attemptId:'new-source',operationId:p2.operationId,fingerprint:p2.fingerprint,sourceSessionId:'s',source:newSource,targetSessionId:'t2',target:target2});
    await fresh.commit('t2',p2,{auth:target2.auth});
    assert.equal((await store.loadHistory('t2','b')).records.length,2);
  }finally{db.close();}
});
