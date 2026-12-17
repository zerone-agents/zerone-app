import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { initDb } from '../../lib/db/migrations';
import { activateSessionStore } from '../../lib/session-store/activate';
import { createAppOperationRuntime } from '../../lib/session-store/runtime';
import { withSessionWrite } from '../../lib/session-store/origins';

test('activation requires host exclusivity, verifies source again, retries preparing, and restarts idempotently',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'activate-')),legacyRoot=join(dir,'legacy');
  let db=new Database(join(dir,'db.sqlite'));initDb(db);
  const options={backupParent:join(dir,'backups'),legacyRoot,assertExclusiveStartup:()=>{}};
  try {
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('old','sid')");
    await mkdir(join(legacyRoot,'sid'),{recursive:true});await writeFile(join(legacyRoot,'sid','transcript.json'),'original');
    await assert.rejects(activateSessionStore(db,{...options,assertExclusiveStartup:()=>{throw new Error('not exclusive');}}),/not exclusive/);
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(),'legacy');
    let checks=0;
    await assert.rejects(activateSessionStore(db,{...options,assertExclusiveStartup:()=>{if(++checks===2)writeFileSync(join(legacyRoot,'sid','transcript.json'),'changed');}}),/source changed/);
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(),'preparing');
    const active=await activateSessionStore(db,options);
    assert.equal(active.alreadyActive,false);
    assert.equal(db.prepare('SELECT backup_path FROM sdk_store_control').pluck().get(),active.backupPath);
    assert.throws(()=>db.exec("INSERT INTO messages(id,session_id,role,content) VALUES ('late','old','user','late')"),/disabled/);
    withSessionWrite(db,changes=>{db.exec("INSERT INTO chat_sessions(id) VALUES ('new')");changes.create('new','native');});
    const runtime=await createAppOperationRuntime('new',{db});await runtime.close();
    db.close();db=new Database(join(dir,'db.sqlite'));initDb(db);
    assert.deepEqual(await activateSessionStore(db,options),{backupPath:active.backupPath,alreadyActive:true});
  } finally {db.close();await rm(dir,{recursive:true,force:true});}
});

test('first access after activation ignores late writes to original legacy JSON',async()=>{
  const {prepareAppSessionAccess}=await import('../../lib/session-store/first-access');
  const {readAppHistory}=await import('../../lib/session-store/app-history');
  const dir=await mkdtemp(join(tmpdir(),'activate-snapshot-')),legacyRoot=join(dir,'legacy');
  const db=new Database(join(dir,'db.sqlite'));initDb(db);
  try {
    withSessionWrite(db,changes=>{db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('old','sid')");changes.create('old','pending');});
    await mkdir(join(legacyRoot,'sid'),{recursive:true});
    const original={metadata:{id:'sid'},messages:[{id:'m',role:'user',content:'frozen original'}]};
    await writeFile(join(legacyRoot,'sid','transcript.json'),JSON.stringify(original));
    await activateSessionStore(db,{backupParent:join(dir,'backups'),legacyRoot,assertExclusiveStartup:()=>{}});
    await writeFile(join(legacyRoot,'sid','transcript.json'),JSON.stringify({...original,messages:[{id:'m',role:'user',content:'late stale write'}]}));
    await prepareAppSessionAccess(db,'old',{baseDir:legacyRoot});
    assert.equal((await readAppHistory(db,'old'))?.messages[0].content,'frozen original');
  } finally {db.close();await rm(dir,{recursive:true,force:true});}
});

test('explicit repair rebuilds an unprepared source but refuses any existing pending import',async()=>{
  const {prepareAppSessionAccess}=await import('../../lib/session-store/first-access');
  const {rebuildImportSnapshot}=await import('../../lib/session-store/rebuild-import-snapshot');
  const {readAppHistory}=await import('../../lib/session-store/app-history');
  const dir=await mkdtemp(join(tmpdir(),'repair-snapshot-')),legacyRoot=join(dir,'legacy');
  const db=new Database(join(dir,'db.sqlite'));initDb(db);
  try {
    withSessionWrite(db,changes=>{db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('old','sid'),('pending','pending-sid')");changes.create('old','pending');changes.create('pending','pending');});
    await mkdir(join(legacyRoot,'sid'),{recursive:true});await writeFile(join(legacyRoot,'sid','transcript.json'),'broken');
    await activateSessionStore(db,{backupParent:join(dir,'backups'),legacyRoot,assertExclusiveStartup:()=>{}});
    await assert.rejects(prepareAppSessionAccess(db,'old'),/not-imported/);
    await writeFile(join(legacyRoot,'sid','transcript.json'),JSON.stringify({metadata:{id:'sid'},messages:[{id:'m',role:'user',content:'repaired'}]}));
    await assert.rejects(prepareAppSessionAccess(db,'old'),/not-imported/);
    await rebuildImportSnapshot(db,'old',legacyRoot);
    assert.equal((await readAppHistory(db,'old'))?.messages[0].content,'repaired');
    await assert.rejects(rebuildImportSnapshot(db,'old',legacyRoot),/cannot replace/);
    db.exec("INSERT INTO sdk_imports VALUES ('pending','pending-sid','op','hash','{}','prepared',NULL)");
    await assert.rejects(rebuildImportSnapshot(db,'pending',legacyRoot),/cannot replace/);
    assert.equal(db.prepare("SELECT operation_id FROM sdk_imports WHERE app_session_id='pending'").pluck().get(),'op');
    assert.equal(db.prepare("SELECT count(*) FROM sdk_import_sources WHERE app_session_id='pending'").pluck().get(),0);
  }finally{db.close();await rm(dir,{recursive:true,force:true});}
});


test('fixed import rejects altered archive or manifest without falling back to valid originals', async () => {
  const { prepareAppSessionAccess } = await import('../../lib/session-store/first-access');
  const dir = await mkdtemp(join(tmpdir(), 'snapshot-integrity-'));
  const legacyRoot = join(dir, 'legacy');
  const db = new Database(join(dir, 'db.sqlite'));
  initDb(db);
  try {
    withSessionWrite(db, changes => {
      db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('old','sid')");
      changes.create('old', 'pending');
    });
    await mkdir(join(legacyRoot, 'sid'), { recursive: true });
    const original = JSON.stringify({metadata:{id:'sid'},messages:[{id:'m',role:'user',content:'original'}]});
    await writeFile(join(legacyRoot, 'sid', 'transcript.json'), original);
    const { backupPath } = await activateSessionStore(db, {
      backupParent: join(dir, 'backups'), legacyRoot, assertExclusiveStartup: () => {},
    });
    const archived = join(dirname(backupPath), 'legacy', 'sid', 'transcript.json');
    await writeFile(archived, original.replace('original', 'tampered'));
    await assert.rejects(prepareAppSessionAccess(db, 'old', {baseDir:legacyRoot}), /not-imported/);
    assert.equal(db.prepare('SELECT count(*) FROM sdk_message_records').pluck().get(), 0);
    assert.equal(db.prepare('SELECT count(*) FROM sdk_operation_journal').pluck().get(), 0);
    await writeFile(archived, original);
    const manifest = await readFile(backupPath);
    await writeFile(backupPath, Buffer.concat([manifest, Buffer.from(' ')]));
    await assert.rejects(prepareAppSessionAccess(db, 'old', {baseDir:legacyRoot}), /not-imported/);
    assert.equal(db.prepare('SELECT count(*) FROM sdk_message_records').pluck().get(), 0);
    await writeFile(backupPath, manifest);
    await prepareAppSessionAccess(db, 'old');
    assert.equal(db.prepare('SELECT count(*) FROM sdk_message_records').pluck().get(), 1);
  } finally {
    db.close();
    await rm(dir, {recursive:true,force:true});
  }
});
