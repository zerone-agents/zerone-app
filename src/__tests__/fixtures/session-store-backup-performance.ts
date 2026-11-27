/** Run with --import ./src/__tests__/unit/setup.ts; never opens a user DB. */
import Database from 'better-sqlite3';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { backupBeforeSessionSchema } from '../../lib/session-store/pre-schema-backup';

if(process.env.ZERONE_TEST_DATA_DIR_OWNER_PID!==String(process.pid))throw new Error('Disposable unit setup required');
const mebibytes=Number(process.argv[2]??64);
if(!Number.isSafeInteger(mebibytes)||mebibytes<1||mebibytes>256)throw new Error('Specify 1 to 256 MiB');
const root=process.env.ZERONE_DATA_DIR!;
const db=new Database(join(root,'old.sqlite'));
try {
  db.pragma('journal_mode=WAL');db.pragma('wal_autocheckpoint=0');
  db.exec("CREATE TABLE chat_sessions(id TEXT PRIMARY KEY,sdk_session_id TEXT); INSERT INTO chat_sessions VALUES ('old','sid'); CREATE TABLE payloads(id INTEGER PRIMARY KEY,data BLOB); PRAGMA user_version=1000");
  db.transaction(()=>{const insert=db.prepare('INSERT INTO payloads(data) VALUES (zeroblob(1048576))');for(let i=0;i<mebibytes;i++)insert.run();})();
  const before=process.memoryUsage(),started=performance.now();
  const folder=backupBeforeSessionSchema(db,1007,{legacyRoot:join(root,'absent-legacy')});assert.ok(folder);
  const elapsedMs=performance.now()-started,after=process.memoryUsage();
  const copy=new Database(join(folder,'database.sqlite'),{readonly:true});
  try {
    assert.equal(copy.prepare('SELECT count(*) FROM payloads').pluck().get(),mebibytes);
    assert.equal(copy.prepare('SELECT sum(length(data)) FROM payloads').pluck().get(),mebibytes*1048576);
    assert.equal(copy.pragma('user_version',{simple:true}),1000);
  } finally {copy.close();}
  assert.equal(db.pragma('user_version',{simple:true}),1000);
  const manifest=JSON.parse(readFileSync(join(folder,'pre-schema-manifest.json'),'utf8'));
  assert.equal(manifest.schemaVersion,1000);assert.equal(manifest.files.length,2);
  console.log(JSON.stringify({payloadMiB:mebibytes,elapsedMs,before,after,maxRssKiB:process.resourceUsage().maxRSS,snapshotBytes:statSync(join(folder,'database.sqlite')).size,sourceWalBytes:statSync(join(root,'old.sqlite-wal')).size}));
} finally {db.close();}
