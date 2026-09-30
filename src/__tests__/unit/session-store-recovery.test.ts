import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation, WriteCoordinator, fingerprintOperation } from '@zerone-agent/agent-sdk/store';
import { installSessionStoreSchema } from '../../lib/session-store/schema';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { createOperationJournal } from '../../lib/session-store/journal';
import { recoverOperation } from '../../lib/session-store/recovery';

test('committed operation survives failed journal release and recovers without duplicate body',async()=>{
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');installSessionStoreSchema(db);
  const store=createTestSessionStore(db), journal=createOperationJournal(db);
  const p=prepareOperation('s',{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:'b',newRecords:[{recordId:'r',message:{id:'m',role:'user',content:'hello'},actor:{kind:'main'}}]}});
  try{
    db.exec("CREATE TRIGGER fail_release BEFORE UPDATE ON sdk_operation_journal BEGIN SELECT RAISE(ABORT,'release failed'); END");
    const coordinator=new WriteCoordinator({store,journal});
    await coordinator.retry('s',p);
    assert.equal(db.prepare('SELECT state FROM sdk_operation_journal').pluck().get(),'prepared');
    assert.equal(JSON.parse(db.prepare('SELECT prepared_json FROM sdk_operation_journal').pluck().get() as string).operationId,p.operationId);
    db.exec('DROP TRIGGER fail_release');
    let resolved=0;
    assert.equal(await recoverOperation(db,p,async()=>{resolved++;return store;}),'handed-off');
    assert.equal(resolved,0);
    assert.equal((await store.loadHistory('s','b')).records.length,1);
    const changed=structuredClone(p);
    changed.payload={kind:'checkpoint',branchId:'other',newRecords:[]};
    changed.fingerprint=fingerprintOperation('s',changed.kind,changed.payload,'expectedRevision' in changed?changed.expectedRevision:undefined);
    await assert.rejects(journal.persist(changed),/conflict/i);
  }finally{db.close();}
});

test('not committed retry preserves ID; another commit CAS conflict is never my success',async()=>{
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');installSessionStoreSchema(db);
  const store=createTestSessionStore(db),journal=createOperationJournal(db);
  const p=prepareOperation('s',{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:'b',newRecords:[]}});
  try{
    await journal.persist(p);
    assert.equal(await recoverOperation(db,p,async()=>store),'handed-off');
    assert.equal((await store.queryOperation('s',p.operationId)).status,'committed');
    const other=prepareOperation('s',{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:'x',newRecords:[]}});
    await journal.persist(other);
    assert.equal(await recoverOperation(db,other,async()=>store),'conflict');
    assert.equal((await store.queryOperation('s',other.operationId)).status,'not-committed');
    db.exec('ALTER TABLE sdk_operation_receipts RENAME TO temporarily_unavailable_receipts');
    assert.equal(await recoverOperation(db,other,async()=>{throw new Error('must not dispatch');}),'unknown');
    assert.equal(db.prepare('SELECT state FROM sdk_operation_journal WHERE operation_id=?').pluck().get(other.operationId),'prepared');
  }finally{db.close();}
});
