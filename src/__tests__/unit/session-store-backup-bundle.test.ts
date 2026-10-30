import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { initDb } from '../../lib/db/migrations';
import { prepareSessionStoreCutover } from '../../lib/session-store/backup';
import { backupSessionBundle, verifySessionBackupBundle } from '../../lib/session-store/backup-bundle';

test('complete backup records missing files, preserves raw bytes and detects source/archive changes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'backup-bundle-')),root=join(dir,'sessions');
  const db=new Database(join(dir,'source.sqlite'));initDb(db);
  try {
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('old','sdk'),('empty',''),('lost','missing')");
    await mkdir(join(root,'sdk'),{recursive:true});
    const original=Buffer.from('original invalid JSON\u0000');
    await writeFile(join(root,'sdk','transcript.json'),original);
    prepareSessionStoreCutover(db);
    const manifest=await backupSessionBundle(db,join(dir,'backups'),root);
    const bundle=await verifySessionBackupBundle(manifest,{db,legacyRoot:root});
    assert.equal(bundle.files.length,4);assert.equal(bundle.files.filter(file=>file.sha256===null).length,3);
    const archive=join(dirname(manifest),'legacy','sdk','transcript.json');
    assert.deepEqual(await readFile(archive),original);
    await writeFile(join(root,'sdk','todos.json'),'new file');
    await assert.rejects(verifySessionBackupBundle(manifest,{db,legacyRoot:root}),/source changed/);
    await rm(join(root,'sdk','todos.json'));
    await writeFile(archive,'corrupt');
    await assert.rejects(verifySessionBackupBundle(manifest),/digest mismatch/);
    assert.deepEqual(await readFile(join(root,'sdk','transcript.json')),original);
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(),'preparing');
  } finally {db.close();await rm(dir,{recursive:true,force:true});}
});

test('non-file source aborts backup rather than recording it as absent',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'backup-bundle-invalid-')),root=join(dir,'sessions');
  const db=new Database(join(dir,'source.sqlite'));initDb(db);
  try {
    db.exec("INSERT INTO chat_sessions(id,sdk_session_id) VALUES ('old','sdk')");
    await mkdir(join(root,'sdk','todos.json'),{recursive:true});
    prepareSessionStoreCutover(db);
    await assert.rejects(backupSessionBundle(db,join(dir,'backups'),root),/regular file/);
    assert.equal(db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get(),'preparing');
  } finally {db.close();await rm(dir,{recursive:true,force:true});}
});
