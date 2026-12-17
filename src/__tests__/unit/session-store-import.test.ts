import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { ensureSessionImported, readLegacyArchive } from '../../lib/session-store/legacy-import';
import { readSessionOrigin } from '../../lib/session-store/origins';
import { prepareOperation } from '@zerone-agent/agent-sdk/store';
import { createTestSessionStore } from './helpers/session-store-fixture';

test('legacy import atomically admits source, preserves metadata/todos and resumes without rereading files',async()=>{
  const home=await mkdtemp(join(tmpdir(),'legacy-import-'));
  let db=new Database(join(home,'db.sqlite'));initDb(db);
  try {
    db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','sdk')");
    db.exec("INSERT INTO messages(id,session_id,role,content) VALUES ('old','app','user','compacted away')");
    db.exec("INSERT INTO messages(id,session_id,role,content,sdk_message_id,hidden,feedback) VALUES ('mapped','app','user','kept','m',1,'positive')");
    db.exec("INSERT INTO sdk_session_bindings VALUES ('sdk','app','sdk')");
    const store=createTestSessionStore(db);
    await store.saveTodos('sdk',prepareOperation('sdk',{kind:'save-todos',todos:[]}));
    const dir=join(home,'sdk');await mkdir(dir);
    const raw=JSON.stringify({metadata:{id:'sdk',cwd:'/old',model:'old',createdAt:'2020',updatedAt:'2020',messageCount:1,revision:0,tag:'tag',activatedTools:['Read']},messages:[{id:'m',role:'user',content:'kept'}]});
    await writeFile(join(dir,'transcript.json'),raw);
    await writeFile(join(dir,'todos.json'),JSON.stringify({todos:[{content:'task',status:'pending',priority:'high'}]}));
    const binding={appSessionId:'app',sessionId:'sdk',rootSessionId:'sdk'};
    const result=await ensureSessionImported(binding,{db,baseDir:home});
    assert.equal(result.status,'imported');
    assert.equal(readSessionOrigin(db,'app')?.origin,'imported');
    const metadata=JSON.parse(db.prepare('SELECT metadata_json FROM sdk_sessions').pluck().get() as string);
    assert.equal(metadata.tag,'tag'); assert.deepEqual(metadata.activatedTools,['Read']);assert.equal(metadata.cwd,'/old');
    assert.equal(JSON.parse(db.prepare('SELECT todos_json FROM sdk_sessions').pluck().get() as string)[0].content,'task');
    assert.equal((await readLegacyArchive('app',{db}))[0].blocks[0],'compacted away');
    assert.equal((await readLegacyArchive('app',{db})).length,1);
    assert.deepEqual(JSON.parse(db.prepare('SELECT attributes_json FROM message_annotations').pluck().get() as string),{hidden:true,feedback:'positive'});
    assert.equal(await readFile(join(dir,'transcript.json'),'utf8'),raw);
    await rm(dir,{recursive:true});
    db.close(); db=new Database(join(home,'db.sqlite')); initDb(db);
    const again=await ensureSessionImported(binding,{db,baseDir:home});
    assert.deepEqual(again,result);
    assert.equal(db.prepare('SELECT count(*) FROM sdk_message_records').pluck().get(),1);
    assert.throws(()=>db.exec("UPDATE messages SET content='changed' WHERE id='old'"),/frozen/i);
  } finally {db.close();await rm(home,{recursive:true,force:true});}
});

test('malformed todos never imports partial transcript',async()=>{
  const home=await mkdtemp(join(tmpdir(),'legacy-invalid-')); const db=new Database(':memory:');initDb(db);
  try {
    db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','sdk')");
    await mkdir(join(home,'sdk'));
    await writeFile(join(home,'sdk','transcript.json'),JSON.stringify({metadata:{id:'sdk'},messages:[]}));
    await writeFile(join(home,'sdk','todos.json'),'bad json');
    assert.equal((await ensureSessionImported({appSessionId:'app',sessionId:'sdk',rootSessionId:'sdk'},{db,baseDir:home})).status,'not-imported');
    assert.equal(db.prepare('SELECT count(*) FROM sdk_branches').pluck().get(),0);
    assert.notEqual(readSessionOrigin(db,'app')?.origin,'imported');
  } finally {db.close();await rm(home,{recursive:true,force:true});}
});

test('failed activation keeps original prepared; recovery ignores changed files and rejects tampered manifest',async()=>{
  const home=await mkdtemp(join(tmpdir(),'legacy-recover-'));const db=new Database(':memory:');initDb(db);
  try {
    db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','sdk')");
    await mkdir(join(home,'sdk'));
    await writeFile(join(home,'sdk','transcript.json'),JSON.stringify({metadata:{id:'sdk'},messages:[{id:'m',role:'user',content:'original'}]}));
    db.exec("CREATE TRIGGER fail_import BEFORE UPDATE OF state ON sdk_imports WHEN new.state='imported' BEGIN SELECT RAISE(ABORT,'test activation failure'); END");
    const binding={appSessionId:'app',sessionId:'sdk',rootSessionId:'sdk'};
    const failed=await ensureSessionImported(binding,{db,baseDir:home});
    assert.equal(failed.status,'already-exists-unknown');
    assert.equal(db.prepare('SELECT COUNT(*) FROM sdk_message_records').pluck().get(),0);
    assert.notEqual(readSessionOrigin(db,'app')?.origin,'imported');
    const frozen=db.prepare('SELECT operation_id,manifest_json FROM sdk_imports').get() as {operation_id:string;manifest_json:string};
    db.exec('DROP TRIGGER fail_import');
    db.prepare("UPDATE sdk_imports SET manifest_json='{}'").run();
    await assert.rejects(ensureSessionImported(binding,{db,baseDir:home}),/manifest/i);
    db.prepare('UPDATE sdk_imports SET manifest_json=?').run(frozen.manifest_json);
    await writeFile(join(home,'sdk','transcript.json'),'invalid now');
    const recovered=await ensureSessionImported(binding,{db,baseDir:home});
    assert.equal(recovered.status,'imported');
    assert.equal(recovered.status==='imported'&&recovered.operationId,frozen.operation_id);
    assert.equal(JSON.parse(db.prepare('SELECT message_json FROM sdk_message_records').pluck().get() as string).content,'original');
  } finally {db.close();await rm(home,{recursive:true,force:true});}
});

test('commit before journal handoff failure recovers by receipt without importing twice',async()=>{
  const home=await mkdtemp(join(tmpdir(),'legacy-handoff-'));const db=new Database(':memory:');initDb(db);
  try {
    db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','sdk')");
    await mkdir(join(home,'sdk'));
    await writeFile(join(home,'sdk','transcript.json'),JSON.stringify({metadata:{id:'sdk'},messages:[]}));
    db.exec("CREATE TRIGGER fail_handoff BEFORE UPDATE ON sdk_operation_journal BEGIN SELECT RAISE(ABORT,'test handoff failure'); END");
    const binding={appSessionId:'app',sessionId:'sdk',rootSessionId:'sdk'};
    await assert.rejects(ensureSessionImported(binding,{db,baseDir:home}),/handoff/);
    assert.equal(readSessionOrigin(db,'app')?.origin,'imported');
    const origin=readSessionOrigin(db,'app');
    db.exec('DROP TRIGGER fail_handoff');await rm(join(home,'sdk'),{recursive:true});
    assert.equal((await ensureSessionImported(binding,{db,baseDir:home})).status,'imported');
    assert.deepEqual(readSessionOrigin(db,'app'),origin);
    assert.deepEqual(db.prepare('SELECT state,prepared_json FROM sdk_operation_journal').get(),{state:'handed-off',prepared_json:null});
  } finally {db.close();await rm(home,{recursive:true,force:true});}
});

test('existing revision-zero transcript is never overwritten or admitted as imported',async()=>{
  const db=new Database(':memory:');initDb(db);
  try {
    db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('app','sdk'); INSERT INTO sdk_session_bindings VALUES ('sdk','app','sdk')");
    const store=createTestSessionStore(db);
    await store.commit('sdk',prepareOperation('sdk',{kind:'import',expectedRevision:null,changeSet:{kind:'import',branchId:'b',newRecords:[],effective:[],context:{segments:[]},metadata:{tag:'keep'},ownership:{rootSessionId:'sdk'},initialRevision:0}}));
    const report=await ensureSessionImported({appSessionId:'app',sessionId:'sdk',rootSessionId:'sdk'},{db,baseDir:'/does-not-exist'});
    assert.equal(report.status,'already-exists-unknown');
    assert.equal((await store.loadSession('sdk'))?.revision,0);
    assert.equal((await store.loadSession('sdk'))?.metadata.tag,'keep');
    assert.equal(readSessionOrigin(db,'app')?.origin,'pending');
  } finally {db.close();}
});
