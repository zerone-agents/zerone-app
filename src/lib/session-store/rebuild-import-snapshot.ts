import type Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, mkdir, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { assertSessionStoreReady } from './cutover';
import { acquireRootLease, assertRootAuthorization, releaseRootLease } from './leases';
import { validateLegacyTranscript, validateLegacyTodos } from './legacy-import';
import { readLegacyFileBytes } from './backup-bundle';
import { trackRuntimeCreation } from './lifecycle';

function sha(bytes:Buffer):string{return createHash('sha256').update(bytes).digest('hex');}
async function durable(path:string,bytes:Buffer|string):Promise<void>{const file=await open(path,'wx',0o600);try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}}
async function sync(path:string):Promise<void>{const dir=await open(path,'r');try{await dir.sync();}finally{await dir.close();}}
function assertUnprepared(db:Database.Database,appId:string,sid:string):void {
  const source=db.prepare('SELECT origin,deleted FROM sdk_session_origins WHERE app_session_id=?').get(appId) as {origin:string;deleted:number}|undefined;
  if(!source || source.origin!=='pending' || source.deleted || db.prepare('SELECT 1 FROM sdk_deleted_scopes WHERE app_scope_id=?').get(appId)
    || db.prepare('SELECT 1 FROM sdk_imports WHERE app_session_id=?').get(appId)
    || db.prepare("SELECT 1 FROM sdk_operation_journal WHERE session_id=? AND state IN ('prepared','committed')").get(sid)
    || db.prepare('SELECT 1 FROM sdk_branches WHERE session_id=?').get(sid)) throw new Error('Import snapshot cannot replace prepared or existing data');
}

/** Explicit repair only. Never changes an existing prepared operation or SQL transcript. */
export async function rebuildImportSnapshot(db:Database.Database,appId:string,legacyRoot:string):Promise<void> {
  const operation=await trackRuntimeCreation(async()=>{
    const result=rebuild(db,appId,legacyRoot);
    return {result,close:()=>result.then(()=>undefined,()=>undefined)};
  });
  try{await operation.result;}finally{await operation.close();}
}
async function rebuild(db:Database.Database,appId:string,legacyRoot:string):Promise<void>{
  assertSessionStoreReady(db);
  if(!db.name || db.name===':memory:' || db.inTransaction)throw new Error('Snapshot repair requires a persistent database outside a transaction');
  const sid=db.prepare('SELECT sdk_session_id FROM chat_sessions WHERE id=?').pluck().get(appId) as string|undefined;
  if(!sid || !/^[a-zA-Z0-9_-]+$/.test(sid))throw new Error('Legacy session identity required');
  const grant=db.transaction(()=>{
    assertUnprepared(db,appId,sid);
    db.prepare('INSERT OR IGNORE INTO sdk_session_bindings VALUES (?,?,?)').run(sid,appId,sid);
    const binding=db.prepare('SELECT app_session_id,root_session_id FROM sdk_session_bindings WHERE session_id=?').get(sid) as {app_session_id:string;root_session_id:string};
    if(binding.app_session_id!==appId || binding.root_session_id!==sid) throw new Error('Import binding conflict');
    return acquireRootLease(db,sid,randomUUID(),300000,Date.now);
  }).immediate();
  try {
    const transcript=await readLegacyFileBytes(join(/* turbopackIgnore: true */ legacyRoot,sid,'transcript.json'));
    if(!transcript || !validateLegacyTranscript(JSON.parse(transcript.toString('utf8')),sid)) throw new Error('A valid legacy transcript is required');
    const todos=await readLegacyFileBytes(join(/* turbopackIgnore: true */ legacyRoot,sid,'todos.json'));
    validateLegacyTodos(todos===null?null:JSON.parse(todos.toString('utf8')));
    const directory=join(/* turbopackIgnore: true */ dirname(db.name),'backups',`import-repair-${randomUUID()}`),folder=join(/* turbopackIgnore: true */ directory,'legacy',sid);
    await mkdir(folder,{recursive:true,mode:0o700});
    await durable(join(/* turbopackIgnore: true */ folder,'transcript.json'),transcript);
    if(todos!==null)await durable(join(/* turbopackIgnore: true */ folder,'todos.json'),todos);
    const files=[{sessionId:sid,name:'transcript.json',sha256:sha(transcript)},{sessionId:sid,name:'todos.json',sha256:todos===null?null:sha(todos)}];
    for(const entry of files) if(entry.sha256!==null && sha(await readFile(join(/* turbopackIgnore: true */ folder,entry.name)))!==entry.sha256)throw new Error('Rebuilt snapshot verification failed');
    for(const entry of files) {
      // This is the user-owned archive, not a build-time asset dependency.
      const current=await readLegacyFileBytes(join(/* turbopackIgnore: true */ legacyRoot,sid,entry.name));
      if((current===null?null:sha(current))!==entry.sha256)throw new Error('Repair source changed while copying');
    }
    const manifest=Buffer.from(JSON.stringify({version:1,sessions:[{appSessionId:appId,sessionId:sid}],files}));
    const manifestPath=join(/* turbopackIgnore: true */ directory,'backup-manifest.json');await durable(manifestPath,manifest);
    await sync(folder);await sync(dirname(folder));await sync(directory);await sync(dirname(directory));
    db.transaction(()=>{
      assertRootAuthorization(db,sid,grant.auth,Date.now());assertUnprepared(db,appId,sid);
      if(db.prepare('SELECT sdk_session_id FROM chat_sessions WHERE id=?').pluck().get(appId)!==sid)throw new Error('Session identity changed');
      db.prepare('INSERT OR REPLACE INTO sdk_import_sources VALUES (?,?,?,?)').run(appId,sid,manifestPath,sha(manifest));
    }).immediate();
  }finally{releaseRootLease(db,grant);}
}
