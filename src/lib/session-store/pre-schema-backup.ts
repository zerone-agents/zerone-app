import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, openSync, closeSync, fsyncSync, writeFileSync, readFileSync, readSync, lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { syncDirectorySync, type DirectorySyncOptions } from './directory-sync';
import { hasBlockingRuntimeLocks } from './runtime-locks';

function hash(bytes: Buffer): string {return createHash('sha256').update(bytes).digest('hex');}
/** Verify durable bytes without allocating another whole database image. */
function hashFile(path: string): string {
  const fd=openSync(path,'r');
  try {
    const digest=createHash('sha256'),buffer=Buffer.allocUnsafe(64*1024);
    for(;;){const length=readSync(fd,buffer,0,buffer.length,null);if(length===0)break;digest.update(buffer.subarray(0,length));}
    return digest.digest('hex');
  } finally {closeSync(fd);}
}
function writeDurable(path: string, bytes: Buffer | string): void {
  const fd=openSync(path,'wx',0o600);
  try {writeFileSync(fd,bytes);fsyncSync(fd);} finally {closeSync(fd);}
}
function optionalBytes(path:string):Buffer|null {
  let stat;
  try{stat=lstatSync(path);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
  if(!stat.isFile())throw new Error('Pre-upgrade backup requires regular legacy files');
  return readFileSync(path);
}

/** Runs before any schema mutation. Retains the original user_version for rollback. */
export function backupBeforeSessionSchema(db: Database.Database, targetVersion:number, options:{legacyRoot?:string;backupParent?:string;directorySync?:DirectorySyncOptions}={}):string|null {
  const version=db.pragma('user_version',{simple:true}) as number;
  if(version>=targetVersion || db.name===':memory:' || !db.name) return null;
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_sessions'").get()
    || !db.prepare('SELECT 1 FROM chat_sessions LIMIT 1').get()) return null;
  if(db.inTransaction)throw new Error('Pre-upgrade backup requires its own transaction');
  // User database backups and legacy archives are runtime data, never bundled assets.
  // Ignore the nested join as well: ignoring resolve alone still traces backups.
  const sourcePath=resolve(/* turbopackIgnore: true */ db.name),parent=resolve(/* turbopackIgnore: true */ options.backupParent??join(/* turbopackIgnore: true */ dirname(sourcePath),'backups'));
  const root=resolve(/* turbopackIgnore: true */ options.legacyRoot??join(/* turbopackIgnore: true */ process.env.HOME??homedir(),'.agents','sessions'));
  const directory=join(/* turbopackIgnore: true */ parent,`pre-schema-${version}-${randomUUID()}`);
  return db.transaction(()=>{
    if(hasBlockingRuntimeLocks(db)) throw new Error('Close running writers before schema upgrade');
    const columns=db.prepare('PRAGMA table_info(chat_sessions)').all() as {name:string}[];
    const references=columns.some(column=>column.name==='sdk_session_id')
      ? db.prepare('SELECT id,sdk_session_id FROM chat_sessions ORDER BY id').all() as {id:string;sdk_session_id:string}[] : [];
    const ids=[...new Set(references.map(row=>row.sdk_session_id).filter(Boolean))].sort();
    if(ids.some(id=>! /^[a-zA-Z0-9_-]+$/.test(id)))throw new Error('Invalid legacy identity before schema upgrade');
    mkdirSync(directory,{recursive:true,mode:0o700});
    const databasePath=join(/* turbopackIgnore: true */ directory,'database.sqlite');
    const image=db.serialize();
    const databaseSha256=hash(image);
    writeDurable(databasePath,image);
    const snapshot=new Database(databasePath,{readonly:true,fileMustExist:true});
    try {
      const integrity=snapshot.pragma('integrity_check') as {integrity_check:string}[];
      if(integrity.length!==1 || integrity[0].integrity_check!=='ok' || snapshot.pragma('user_version',{simple:true})!==version) throw new Error('Pre-upgrade database verification failed');
    } finally {snapshot.close();}
    const files:{sessionId:string;name:string;sha256:string|null}[]=[];
    for(const sessionId of ids) for(const name of ['transcript.json','todos.json']) {
      const bytes=optionalBytes(join(/* turbopackIgnore: true */ root,sessionId,name));
      const sha256=bytes===null?null:hash(bytes);
      files.push({sessionId,name,sha256});
      if(bytes===null)continue;
      const folder=join(/* turbopackIgnore: true */ directory,'legacy',sessionId);mkdirSync(folder,{recursive:true,mode:0o700});
      writeDurable(join(/* turbopackIgnore: true */ folder,name),bytes);
      if(hashFile(join(/* turbopackIgnore: true */ folder,name))!==sha256)throw new Error('Pre-upgrade file verification failed');
      syncDirectorySync(folder,options.directorySync);
    }
    for(const file of files) {
      const bytes=optionalBytes(join(/* turbopackIgnore: true */ root,file.sessionId,file.name));
      if((bytes===null?null:hash(bytes))!==file.sha256)throw new Error('Legacy source changed during pre-upgrade backup');
    }
    if(hashFile(databasePath)!==databaseSha256)throw new Error('Pre-upgrade database digest mismatch');
    if(files.some(file=>file.sha256!==null))syncDirectorySync(join(/* turbopackIgnore: true */ directory,'legacy'),options.directorySync);
    writeDurable(join(/* turbopackIgnore: true */ directory,'pre-schema-manifest.json'),JSON.stringify({version:1,sourcePath,schemaVersion:version,targetVersion,databaseSha256,legacyRoot:root,references,files}));
    syncDirectorySync(directory,options.directorySync);syncDirectorySync(parent,options.directorySync);
    return directory;
  }).immediate();
}
