import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { createOperationJournal } from '../../lib/session-store/journal';
import { recordProducerStart, recordProducerEnd, sealGeneration, finalizeGeneration } from '../../lib/session-store/generation';

test('terminal output is not saved until all producers and prepared operations settle',async()=>{
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');initDb(db);
  db.prepare("INSERT INTO chat_sessions (id) VALUES ('app')").run();
  const lifecycle=new StreamGenerationStore(db),key={appSessionId:'app',generationId:'g'};
  lifecycle.registerStreamGeneration('app','g',1);
  const store=createTestSessionStore(db),journal=createOperationJournal(db,key);
  const p=prepareOperation('sdk',{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:'b',newRecords:[{recordId:'r',message:{id:'m',role:'assistant',content:'saved'},actor:{kind:'main'}}]}});
  try{
    recordProducerStart(db,key,'main');await journal.persist(p);
    lifecycle.markGenerationTerminal('app','g',3);
    assert.throws(()=>sealGeneration(db,key),/producer/);
    recordProducerEnd(db,key,'main');sealGeneration(db,key);
    assert.throws(()=>finalizeGeneration(db,key),/receipt/);
    assert.equal(lifecycle.readPersistedGeneration('app','g'),null);
    await store.commit('sdk',p); // crash window: journal.release did not happen
    const before=lifecycle.listGenerationInventory('app').inventoryRevision;
    finalizeGeneration(db,key);
    assert.equal(lifecycle.listGenerationInventory('app').inventoryRevision,before+1);
    assert.deepEqual(lifecycle.readPersistedGeneration('app','g')?.messageIds,['r']);
    assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(),0);
    assert.equal(db.prepare('SELECT prepared_json FROM sdk_operation_journal').pluck().get(),null);
    finalizeGeneration(db,key);
    assert.equal(lifecycle.listGenerationInventory('app').inventoryRevision,before+1);
    await assert.rejects(journal.persist(prepareOperation('sdk',{kind:'save-todos',todos:[]})),/sealed/);
  }finally{db.close();}
});
