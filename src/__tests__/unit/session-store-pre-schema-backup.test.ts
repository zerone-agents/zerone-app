import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupBeforeSessionSchema } from '../../lib/session-store/pre-schema-backup';

test('pre-schema backup retains original schema/version and legacy bytes before migration',()=>{
  const dir=mkdtempSync(join(tmpdir(),'pre-schema-')),root=join(dir,'legacy');
  const db=new Database(join(dir,'db.sqlite'));
  try {
    db.pragma('journal_mode=WAL');
    db.exec("CREATE TABLE chat_sessions(id TEXT PRIMARY KEY,sdk_session_id TEXT); INSERT INTO chat_sessions VALUES ('app','sid'); PRAGMA user_version=1000");
    mkdirSync(join(root,'sid'),{recursive:true});writeFileSync(join(root,'sid','transcript.json'),'original'.repeat(20001));
    const backup=backupBeforeSessionSchema(db,1007,{legacyRoot:root})!;
    const copy=new Database(join(backup,'database.sqlite'),{readonly:true});
    try {assert.equal(copy.pragma('user_version',{simple:true}),1000);assert.equal(copy.prepare('SELECT sdk_session_id FROM chat_sessions').pluck().get(),'sid');assert.equal(copy.prepare("SELECT count(*) FROM sqlite_master WHERE name='sdk_sessions'").pluck().get(),0);} finally {copy.close();}
    assert.equal(readFileSync(join(backup,'legacy','sid','transcript.json'),'utf8'),'original'.repeat(20001));
    assert.equal(db.pragma('user_version',{simple:true}),1000);
    const manifest=JSON.parse(readFileSync(join(backup,'pre-schema-manifest.json'),'utf8'));
    assert.equal(manifest.databaseSha256,createHash('sha256').update(readFileSync(join(backup,'database.sqlite'))).digest('hex'));
    assert.equal(manifest.files.find((file:{name:string})=>file.name==='transcript.json').sha256,createHash('sha256').update('original'.repeat(20001)).digest('hex'));
    assert.equal(manifest.files.find((file:{name:string})=>file.name==='todos.json').sha256,null);
    db.pragma('user_version=1007');assert.equal(backupBeforeSessionSchema(db,1007,{legacyRoot:root}),null);
  } finally {db.close();rmSync(dir,{recursive:true,force:true});}
});
