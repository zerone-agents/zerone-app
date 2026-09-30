import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { WriteCoordinator, prepareOperation } from '@zerone-agent/agent-sdk/store';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { appendSessionMessage } from '../../lib/session-store/operations';

test('first append atomically creates transcript and preserves earlier todos',async()=>{
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');installSessionStoreSchema(db);
  const store=createTestSessionStore(db),coordinator=new WriteCoordinator({store});
  try{
    const todos=[{content:'task',status:'pending' as const,priority:'high' as const}];
    await store.saveTodos('s',prepareOperation('s',{kind:'save-todos',todos}));
    const result=await appendSessionMessage(store,coordinator,{appSessionId:'app',sessionId:'s',rootSessionId:'s'},{role:'user',content:'image'},false);
    assert.equal(result.receipt.kind,'checkpoint');
    assert.deepEqual(await store.loadTodos('s'),todos);
    assert.deepEqual(await store.loadContext('s',result.identity.branchId),[]);
    const second=await appendSessionMessage(store,coordinator,{appSessionId:'app',sessionId:'s',rootSessionId:'s'},{role:'assistant',content:'done'},true);
    assert.equal(second.receipt.kind,'append');
    assert.equal((await store.loadHistory('s',result.identity.branchId)).records.length,2);
    assert.equal((await store.loadContext('s',result.identity.branchId))[0].content,'done');
  }finally{db.close();}
});
