import { projectAppRecords } from '../../lib/session-store/app-history';
import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { initDb } from '../../lib/db/migrations';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { createTestSessionStore } from './helpers/session-store-fixture';
import { createOperationJournal } from '../../lib/session-store/journal';
import { recordProducerStart, recordProducerEnd, sealGeneration, finalizeGeneration } from '../../lib/session-store/generation';

test('terminal output is not saved until all producers and prepared operations settle',async(t)=>{
  const db=new Database(':memory:');db.pragma('foreign_keys=ON');initDb(db);
  db.prepare("INSERT INTO chat_sessions (id,sdk_session_id) VALUES ('app','sdk')").run();
  db.prepare("INSERT INTO sdk_session_bindings VALUES ('sdk','app','sdk')").run();
  const lifecycle=new StreamGenerationStore(db),key={appSessionId:'app',generationId:'g'};
  lifecycle.registerStreamGeneration('app','g',1);
  const store=createTestSessionStore(db),journal=createOperationJournal(db,key);
  const p=prepareOperation('sdk',{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:'b',newRecords:[{recordId:'r',message:{id:'m',role:'assistant',content:'saved'},actor:{kind:'main'}}]}});
  try{
    recordProducerStart(db,key,'main');await journal.persist(p);
    t.mock.method(Date, 'now', () => 42001);
    lifecycle.markGenerationTerminal('app','g',3);
    t.mock.method(Date, 'now', () => 99001);
    assert.throws(()=>sealGeneration(db,key),/producer/);
    recordProducerEnd(db,key,'main');sealGeneration(db,key);
    assert.throws(()=>finalizeGeneration(db,key),/receipt/);
    assert.equal(lifecycle.readPersistedGeneration('app','g'),null);
    await store.commit('sdk',p); // crash window: journal.release did not happen
    const before=lifecycle.listGenerationInventory('app').inventoryRevision;
    const usage = { inputTokens: 120, outputTokens: 20, totalInputTokens: 200, cacheReadTokens: 80, cacheCreationTokens: 0 };
    finalizeGeneration(db,key,usage);
    assert.equal(lifecycle.listGenerationInventory('app').inventoryRevision,before+1);
    assert.deepEqual(lifecycle.readPersistedGeneration('app','g')?.messageIds,['r']);
    assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(),0);
    const annotation = db.prepare('SELECT attributes_json FROM message_annotations WHERE record_id=?').pluck().get('r') as string;
    assert.equal(JSON.parse(annotation).durationMs, 42000);
    const history = await store.loadHistory('sdk','b');
    const [message] = projectAppRecords(db,'app','sdk','b',history.records);
    assert.equal(message.durationMs,42000);
    assert.deepEqual(message.token_usage, usage);
    assert.equal(db.prepare('SELECT prepared_json FROM sdk_operation_journal').pluck().get(),null);
    finalizeGeneration(db,key);
    assert.equal(lifecycle.listGenerationInventory('app').inventoryRevision,before+1);
    await assert.rejects(journal.persist(prepareOperation('sdk',{kind:'save-todos',todos:[]})),/sealed/);
  }finally{db.close();}
});

test('whole-turn duration belongs to the unified assistant work group across automatic compact', async t => {
  const db=new Database(':memory:');initDb(db);
  t.after(()=>db.close());
  db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','sdk'); INSERT INTO sdk_session_bindings VALUES ('sdk','app','sdk')");
  const key={appSessionId:'app',generationId:'compact-turn'};
  const lifecycle=new StreamGenerationStore(db),store=createTestSessionStore(db),journal=createOperationJournal(db,key);
  lifecycle.registerStreamGeneration('app',key.generationId,1000);
  recordProducerStart(db,key,'main');
  const first=prepareOperation('sdk',{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:'b',newRecords:[
    {recordId:'a',message:{id:'a',role:'assistant',content:[{type:'tool_use',id:'tool',name:'Read',input:{}}]},actor:{kind:'main'}},
    {recordId:'t',message:{id:'t',role:'user',content:[{type:'tool_result',tool_use_id:'tool',content:'result'}]},actor:{kind:'main'}},
  ]}});
  await journal.persist(first);await store.commit('sdk',first);
  const summary={summaryRecordId:'s',covers:{branchId:'b',recordIds:['a','t']}};
  const compact=prepareOperation('sdk',{kind:'compact',expectedRevision:(await store.loadSession('sdk'))!.revision,changeSet:{kind:'compact',branchId:'b',newRecords:[{recordId:'s',kind:'summary',actor:{kind:'sdk'},message:{id:'s',role:'assistant',content:'summary'}}],summary,context:{segments:[{kind:'summary',...summary}]}}});
  await journal.persist(compact);await store.commit('sdk',compact);
  const last=prepareOperation('sdk',{kind:'checkpoint',expectedRevision:(await store.loadSession('sdk'))!.revision,changeSet:{kind:'checkpoint',branchId:'b',newRecords:[{recordId:'z',actor:{kind:'main'},message:{id:'z',role:'assistant',content:'final answer'}}]}});
  await journal.persist(last);await store.commit('sdk',last);
  t.mock.method(Date,'now',()=>43000);
  lifecycle.markGenerationTerminal('app',key.generationId,9);
  recordProducerEnd(db,key,'main');sealGeneration(db,key);finalizeGeneration(db,key);
  const projected=projectAppRecords(db,'app','sdk','b',(await store.loadHistory('sdk','b',{includeSuperseded:true})).records);
  assert.equal(projected.length,1);
  assert.deepEqual(JSON.parse(projected[0].content).map((block:{type:string})=>block.type),['tool_use','tool_result','compact','text']);
  assert.equal(projected[0].durationMs,42000);
  assert.deepEqual(projected[0].sources.map(source=>source.recordId),['a','t','s','z']);
  finalizeGeneration(db,key);
  assert.equal(db.prepare('SELECT count(*) FROM message_annotations').pluck().get(),1);
});
