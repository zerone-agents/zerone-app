import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDb } from '../../lib/db/migrations';
import { withSessionWrite } from '../../lib/session-store/origins';
import { prepareAppSessionAccess } from '../../lib/session-store/first-access';

test('first access imports once, survives deleted source files, and rejects missing legacy input', async () => {
  const db = new Database(':memory:'); initDb(db);
  const home = await mkdtemp(join(tmpdir(), 'first-access-'));
  try {
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    withSessionWrite(db, changes => {
      db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('old','sdk'),('missing','lost'),('empty','')");
      for (const id of ['old','missing','empty']) changes.create(id,'pending');
      db.exec("INSERT INTO chat_sessions(id) VALUES ('new')"); changes.create('new','native');
    });
    await mkdir(join(home,'sdk'));
    await writeFile(join(home,'sdk','transcript.json'), JSON.stringify({ metadata: { id: 'sdk' }, messages: [{ id: 'm', role: 'user', content: 'original' }] }));
    await prepareAppSessionAccess(db,'old',{baseDir:home});
    assert.equal(db.prepare("SELECT origin FROM sdk_session_origins WHERE app_session_id='old'").pluck().get(),'imported');
    assert.equal(db.prepare('SELECT count(*) FROM sdk_message_records').pluck().get(),1);
    await rm(join(home,'sdk'),{recursive:true});
    await prepareAppSessionAccess(db,'old',{baseDir:home});
    assert.equal(db.prepare('SELECT count(*) FROM sdk_message_records').pluck().get(),1);
    await assert.rejects(prepareAppSessionAccess(db,'missing',{baseDir:home}),/not-imported/);
    await assert.rejects(prepareAppSessionAccess(db,'empty',{baseDir:home}),/missing legacy SDK identity/);
    assert.equal(db.prepare("SELECT sdk_session_id FROM chat_sessions WHERE id='empty'").pluck().get(),'');
    await prepareAppSessionAccess(db,'new',{baseDir:home});
    assert.equal(db.prepare("SELECT count(*) FROM sdk_imports WHERE app_session_id='new'").pluck().get(),0);
  } finally { db.close(); await rm(home,{recursive:true,force:true}); }
});

test('history first access imports before runtime resume; missing input never starts a producer', async () => {
  const { readAppHistory } = await import('../../lib/session-store/app-history');
  const { createAppOperationRuntime } = await import('../../lib/session-store/runtime');
  const { appendSessionMessage } = await import('../../lib/session-store/operations');
  const home = await mkdtemp(join(tmpdir(), 'first-access-runtime-'));
  const db = new Database(join(home,'db.sqlite')); initDb(db);
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  try {
    withSessionWrite(db, changes => {
      db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('old','sdk'),('missing','lost')");
      changes.create('old','pending'); changes.create('missing','pending');
    });
    const dir = join(home,'.agents','sessions','sdk');
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'transcript.json'), JSON.stringify({metadata:{id:'sdk'},messages:[{id:'m',role:'user',content:'legacy original'}]}));
    const {activateSessionStore}=await import('../../lib/session-store/activate');
    await activateSessionStore(db,{backupParent:join(home,'backups'),legacyRoot:join(home,'.agents','sessions'),assertExclusiveStartup:()=>{}});
    assert.equal((await readAppHistory(db,'old'))?.messages[0].content,'legacy original');
    const runtime = await createAppOperationRuntime('old',{db});
    try {
      assert.equal(runtime.agentOptions.resume,'sdk');
      // A settled import must not reacquire the held writer lease on every read.
      assert.equal((await readAppHistory(db,'old'))?.messages.length,1);
      await runtime.run(() => appendSessionMessage(runtime.store,runtime.coordinator,{appSessionId:'old',sessionId:'sdk',rootSessionId:'sdk'},{role:'assistant',content:'new response'},true));
    } finally { await runtime.close(); }
    assert.deepEqual((await readAppHistory(db,'old'))?.messages.map(message=>message.content),['legacy original','new response']);
    await assert.rejects(createAppOperationRuntime('missing',{db}),/not-imported/);
    assert.equal(db.prepare("SELECT count(*) FROM sdk_generation_producers WHERE app_session_id='missing'").pluck().get(),0);
    assert.equal(db.prepare("SELECT count(*) FROM sdk_branches WHERE session_id='lost'").pluck().get(),0);
  } finally {
    if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
    db.close(); await rm(home,{recursive:true,force:true});
  }
});
