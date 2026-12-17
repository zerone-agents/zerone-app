import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDb } from '../../lib/db/migrations';
import { installSessionStoreWriteBarrier, withSessionStoreMutation } from '../../lib/session-store/write-barrier';
import { withSessionWrite } from '../../lib/session-store/origins';

test('cutover barriers reject old connections and legacy body writes while permitting scoped new mutations', () => {
  const dir=mkdtempSync(join(tmpdir(),'write-barrier-')); const path=join(dir,'db.sqlite');
  const db=new Database(path); initDb(db);
  // Simulates a process that opened the database before cutover and never registers the capability.
  const old=new Database(path);
  try {
    db.exec("INSERT INTO chat_sessions(id) VALUES ('old'); INSERT INTO messages(id,session_id,role,content) VALUES ('m','old','user','original')");
    db.transaction(()=>{ installSessionStoreWriteBarrier(db); db.exec("UPDATE sdk_store_control SET cutover_state='preparing'"); }).immediate();
    for(const connection of [db,old]) {
      assert.throws(()=>connection.exec("INSERT INTO messages(id,session_id,role,content) VALUES ('late','old','user','late')"));
      assert.throws(()=>connection.exec("UPDATE messages SET content='lost' WHERE id='m'"));
      assert.throws(()=>connection.exec("DELETE FROM messages WHERE id='m'"));
      assert.throws(()=>connection.exec("DELETE FROM chat_sessions WHERE id='old'"));
    }
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    withSessionWrite(db,changes=>{ db.exec("INSERT INTO chat_sessions(id) VALUES ('new')"); changes.create('new','native'); });
    db.exec("INSERT INTO sdk_generation_control VALUES ('new','g',0); INSERT INTO sdk_generation_producers VALUES ('new','g','p',0)");
    assert.throws(()=>withSessionWrite(db,changes=>{db.exec("DELETE FROM chat_sessions WHERE id='new'");changes.remove('new');}),/purge is incomplete/);
    db.exec("UPDATE sdk_generation_producers SET ended=1 WHERE app_session_id='new'");
    assert.throws(()=>db.exec("UPDATE chat_sessions SET title='unscoped' WHERE id='new'"),/authorization/);
    assert.throws(()=>db.transaction(()=>withSessionStoreMutation(db,()=>{throw new Error('rollback');}))(),/rollback/);
    assert.throws(()=>db.exec("DELETE FROM chat_sessions WHERE id='new'"),/authorization/);
    withSessionWrite(db,changes=>{ db.exec("DELETE FROM messages WHERE session_id='old'; DELETE FROM chat_sessions WHERE id='old'"); changes.remove('old'); });
    assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(),0);
    assert.throws(()=>old.exec("INSERT INTO chat_sessions(id) VALUES ('stale')"));
  } finally {old.close();db.close();rmSync(dir,{recursive:true,force:true});}
});

test('preparing also rejects new application mutations and the barrier survives reopen', () => {
  const dir=mkdtempSync(join(tmpdir(),'write-barrier-reopen-')); const path=join(dir,'db.sqlite');
  let db=new Database(path); initDb(db);
  try {
    db.exec("INSERT INTO chat_sessions(id) VALUES ('old')");
    installSessionStoreWriteBarrier(db);
    db.exec("UPDATE sdk_store_control SET cutover_state='preparing'");
    assert.throws(()=>withSessionWrite(db,changes=>{db.exec("INSERT INTO chat_sessions(id) VALUES ('late')");changes.create('late','native');}),/preparing/);
    db.close(); db=new Database(path); initDb(db);
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(),'preparing');
    assert.throws(()=>db.exec("DELETE FROM chat_sessions WHERE id='old'"),/authorization/);
  } finally {db.close();rmSync(dir,{recursive:true,force:true});}
});
