import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { initDb } from '../../lib/db/migrations';
import { prepareSessionStoreCutover, backupSessionDatabase, verifySessionDatabaseBackup } from '../../lib/session-store/backup';

test('cutover backup preserves data and remains preparing on backup failure or corruption',async()=>{
  const home=await mkdtemp(join(tmpdir(),'session-backup-'));const db=new Database(join(home,'source.sqlite'));initDb(db);
  try {
    db.exec("INSERT INTO chat_sessions(id) VALUES ('old'); INSERT INTO messages(id,session_id,role,content) VALUES ('m','old','user','keep')");
    prepareSessionStoreCutover(db);
    const blocked=join(home,'not-directory');await writeFile(blocked,'occupied');
    await assert.rejects(backupSessionDatabase(db,blocked));
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(),'preparing');
    const receipt=await backupSessionDatabase(db,home);
    const copy=new Database(receipt.databasePath,{readonly:true});
    try {assert.equal(copy.prepare('SELECT content FROM messages').pluck().get(),'keep');} finally {copy.close();}
    const manifest=join(dirname(receipt.databasePath),'database-manifest.json');
    assert.deepEqual(await verifySessionDatabaseBackup(manifest),receipt);
    await writeFile(receipt.databasePath,'corruption');
    await assert.rejects(verifySessionDatabaseBackup(manifest),/digest/);
    assert.equal(db.prepare('SELECT content FROM messages').pluck().get(),'keep');
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(),'preparing');
  } finally {db.close();await rm(home,{recursive:true,force:true});}
});

test('live legacy lease prevents entering preparing',async()=>{
  const home=await mkdtemp(join(tmpdir(),'session-backup-busy-'));const db=new Database(join(home,'source.sqlite'));initDb(db);
  try {
    db.exec("INSERT INTO chat_sessions(id) VALUES ('busy'); INSERT INTO session_runtime_locks(session_id,lock_id,owner,expires_at) VALUES ('busy','lock','old','2999-01-01 00:00:00')");
    assert.throws(()=>prepareSessionStoreCutover(db),/settled writers/);
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(),'legacy');
  } finally {db.close();await rm(home,{recursive:true,force:true});}
});
