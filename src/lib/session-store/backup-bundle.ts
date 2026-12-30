import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { lstat, mkdir, open, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { backupSessionDatabase, verifySessionDatabaseBackup, type SessionDatabaseBackup } from './backup';
import { readCutoverState } from './cutover';
import { syncDirectory, type DirectorySyncOptions } from './directory-sync';

// Archive and manifest paths are runtime data, including nested path operations.
type LegacyName = 'transcript.json' | 'todos.json';
interface SessionReference { appSessionId: string; sessionId: string }
interface FileEntry { sessionId: string; name: LegacyName; sha256: string | null }
export interface SessionBackupBundle {
  version: 1;
  database: SessionDatabaseBackup;
  legacyRoot: string;
  sessions: SessionReference[];
  files: FileEntry[];
}
const names: LegacyName[] = ['transcript.json','todos.json'];
function references(db: Database.Database): SessionReference[] {
  return db.prepare('SELECT id AS appSessionId,sdk_session_id AS sessionId FROM chat_sessions ORDER BY id').all() as SessionReference[];
}
function expectedFiles(sessions: SessionReference[]): Omit<FileEntry,'sha256'>[] {
  const ids=[...new Set(sessions.map(session=>session.sessionId).filter(Boolean))].sort();
  if(ids.some(id=>! /^[a-zA-Z0-9_-]+$/.test(id))) throw new Error('Invalid legacy session identity in backup');
  return ids.flatMap(sessionId=>names.map(name=>({sessionId,name})));
}
function hash(bytes: Buffer): string { return createHash('sha256').update(bytes).digest('hex'); }
export async function readLegacyFileBytes(path: string): Promise<Buffer | null> {
  let stat;
  try {stat=await lstat(path);}
  catch(error) {
    if((error as NodeJS.ErrnoException).code==='ENOENT') return null;
    throw error;
  }
  if(!stat.isFile()) throw new Error('Backup source must be a regular file');
  // Disappearing after discovery is a read failure, not an absent-file snapshot.
  return readFile(path);
}
async function durableWrite(path: string, bytes: Buffer | string): Promise<void> {
  const file=await open(path,'wx',0o600);
  try {await file.writeFile(bytes);await file.sync();} finally {await file.close();}
}
/** Copies original bytes, including invalid JSON, without treating read errors as absence. */
export async function backupSessionBundle(db: Database.Database, backupParent: string, legacyRoot: string, directorySync?: DirectorySyncOptions): Promise<string> {
  const database=await backupSessionDatabase(db,backupParent,directorySync);
  const directory=dirname(database.databasePath);
  const copy=new Database(database.databasePath,{readonly:true,fileMustExist:true});
  let sessions:SessionReference[];
  try {sessions=references(copy);} finally {copy.close();}
  const files:FileEntry[]=[];
  const root=resolve(/* turbopackIgnore: true */ legacyRoot);
  await mkdir(join(/* turbopackIgnore: true */ directory,'legacy'),{mode:0o700});
  for(const entry of expectedFiles(sessions)) {
    const bytes=await readLegacyFileBytes(join(/* turbopackIgnore: true */ root,entry.sessionId,entry.name));
    files.push({...entry,sha256:bytes===null?null:hash(bytes)});
    if(bytes===null) continue;
    const folder=join(/* turbopackIgnore: true */ directory,'legacy',entry.sessionId);
    await mkdir(folder,{recursive:true,mode:0o700});
    await durableWrite(join(/* turbopackIgnore: true */ folder,entry.name),bytes);
    await syncDirectory(folder,directorySync);
  }
  await syncDirectory(join(/* turbopackIgnore: true */ directory,'legacy'),directorySync);
  const bundle:SessionBackupBundle={version:1,database,legacyRoot:root,sessions,files};
  const manifestPath=join(/* turbopackIgnore: true */ directory,'backup-manifest.json');
  await durableWrite(manifestPath,JSON.stringify(bundle));
  await syncDirectory(directory,directorySync);
  await verifySessionBackupBundle(manifestPath,{db,legacyRoot:root});
  return manifestPath;
}

/** With a live database, also verifies its identity, registered references and source bytes. */
export async function verifySessionBackupBundle(manifestPath: string, current?: {db:Database.Database;legacyRoot:string}): Promise<SessionBackupBundle> {
  const directory=dirname(resolve(/* turbopackIgnore: true */ manifestPath));
  const bundle=JSON.parse(await readFile(manifestPath,'utf8')) as SessionBackupBundle;
  const database=await verifySessionDatabaseBackup(join(/* turbopackIgnore: true */ directory,'database-manifest.json'));
  if(bundle.version!==1 || JSON.stringify(bundle.database)!==JSON.stringify(database) || typeof bundle.legacyRoot!=='string'
    || !Array.isArray(bundle.sessions) || !Array.isArray(bundle.files)) throw new Error('Invalid backup bundle manifest');
  const copy=new Database(database.databasePath,{readonly:true,fileMustExist:true});
  let sessions:SessionReference[];
  try {sessions=references(copy);} finally {copy.close();}
  if(JSON.stringify(bundle.sessions)!==JSON.stringify(sessions)) throw new Error('Backup session references changed');
  const expected=expectedFiles(sessions);
  if(bundle.files.length!==expected.length) throw new Error('Incomplete backup file manifest');
  for(let i=0;i<expected.length;i++) {
    const entry=bundle.files[i], wanted=expected[i];
    if(!entry || entry.sessionId!==wanted.sessionId || entry.name!==wanted.name || !(entry.sha256===null || typeof entry.sha256==='string'&&/^[a-f0-9]{64}$/.test(entry.sha256))) throw new Error('Invalid backup file identity');
    const archived=await readLegacyFileBytes(join(/* turbopackIgnore: true */ directory,'legacy',entry.sessionId,entry.name));
    if((archived===null?null:hash(archived))!==entry.sha256) throw new Error('Backup file digest mismatch');
    if(current) {
      const source=await readLegacyFileBytes(join(/* turbopackIgnore: true */ resolve(/* turbopackIgnore: true */ current.legacyRoot),entry.sessionId,entry.name));
      if((source===null?null:hash(source))!==entry.sha256) throw new Error('Legacy source changed since backup');
    }
  }
  if(current && (readCutoverState(current.db)!=='preparing' || resolve(/* turbopackIgnore: true */ current.db.name)!==database.sourcePath
    || resolve(/* turbopackIgnore: true */ current.legacyRoot)!==bundle.legacyRoot || JSON.stringify(references(current.db))!==JSON.stringify(sessions))) throw new Error('Backup source identity changed');
  return bundle;
}
