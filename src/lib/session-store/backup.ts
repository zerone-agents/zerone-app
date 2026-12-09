import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, chmod, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { readCutoverState } from './cutover';
import { installSessionStoreWriteBarrier } from './write-barrier';

// Backup paths belong to user data; path construction must not create build assets.
export interface SessionDatabaseBackup { version: 1; databasePath: string; sha256: string; schemaVersion: number; sourcePath: string }
export function assertCutoverQuiescent(db: Database.Database, now = Date.now()): void {
    if (db.prepare("SELECT 1 FROM stream_generations WHERE interrupted_at IS NULL AND commit_token IS NULL AND state IN ('running','terminal-awaiting-persist') LIMIT 1").get()
      || db.prepare('SELECT 1 FROM sdk_generation_producers WHERE ended=0 LIMIT 1').get()
      || db.prepare('SELECT 1 FROM sdk_root_leases WHERE expires_at_ms>? LIMIT 1').get(now)
      || db.prepare("SELECT 1 FROM sdk_operation_journal WHERE state IN ('prepared','committed') LIMIT 1").get()
      || db.prepare('SELECT 1 FROM session_runtime_locks WHERE expires_at>? LIMIT 1').get(new Date(now).toISOString().replace('T',' ').split('.')[0])) {
      throw new Error('SessionStore cutover requires settled writers');
    }
}
export function prepareSessionStoreCutover(db: Database.Database, now = Date.now()): void {
  db.transaction(() => {
    if (readCutoverState(db) === 'active') throw new Error('SessionStore is already active');
    assertCutoverQuiescent(db, now);
    installSessionStoreWriteBarrier(db);
    db.exec("UPDATE sdk_store_control SET cutover_state='preparing' WHERE id=1");
  }).immediate();
}
async function syncDirectory(path: string): Promise<void> {
  const handle=await open(path,'r');
  try {await handle.sync();} finally {await handle.close();}
}
async function digest(path: string): Promise<string> {
  const hash=createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** Database portion only. Activation additionally requires the legacy-file archive. */
export async function backupSessionDatabase(db: Database.Database, backupParent: string): Promise<SessionDatabaseBackup> {
  if (db.inTransaction || readCutoverState(db)!=='preparing') throw new Error('Backup requires preparing outside a transaction');
  if (!db.name || db.name===':memory:') throw new Error('Backup requires a persistent source database');
  const sourcePath=resolve(/* turbopackIgnore: true */ db.name);
  const directory=join(/* turbopackIgnore: true */ resolve(/* turbopackIgnore: true */ backupParent),`session-store-${randomUUID()}`);
  await mkdir(directory,{recursive:true,mode:0o700});
  const databasePath=join(/* turbopackIgnore: true */ directory,'database.sqlite');
  await db.backup(databasePath);
  await chmod(databasePath,0o600);
  const file=await open(databasePath,'r+');
  try {await file.sync();} finally {await file.close();}
  const copy=new Database(databasePath,{readonly:true,fileMustExist:true});
  let schemaVersion:number;
  try {
    const checks=copy.pragma('integrity_check') as {integrity_check:string}[];
    if (checks.length!==1 || checks[0].integrity_check!=='ok' || readCutoverState(copy)!=='preparing') throw new Error('Backup integrity verification failed');
    schemaVersion=copy.pragma('user_version',{simple:true}) as number;
    if (schemaVersion!==db.pragma('user_version',{simple:true})) throw new Error('Backup schema mismatch');
  } finally {copy.close();}
  const receipt:SessionDatabaseBackup={version:1,databasePath,sourcePath,sha256:await digest(databasePath),schemaVersion};
  const manifest=await open(join(/* turbopackIgnore: true */ directory,'database-manifest.json'),'wx',0o600);
  try {await manifest.writeFile(JSON.stringify(receipt));await manifest.sync();} finally {await manifest.close();}
  await syncDirectory(directory);
  await syncDirectory(resolve(/* turbopackIgnore: true */ backupParent));
  // Verify persisted bytes rather than trusting the in-memory receipt.
  await verifySessionDatabaseBackup(join(/* turbopackIgnore: true */ directory,'database-manifest.json'));
  if(readCutoverState(db)!=='preparing') throw new Error('Cutover state changed during backup');
  return receipt;
}
export async function verifySessionDatabaseBackup(manifestPath: string): Promise<SessionDatabaseBackup> {
  const receipt=JSON.parse(await readFile(manifestPath,'utf8')) as SessionDatabaseBackup;
  if(receipt.version!==1 || typeof receipt.databasePath!=='string' || receipt.databasePath!==join(/* turbopackIgnore: true */ dirname(resolve(/* turbopackIgnore: true */ manifestPath)),'database.sqlite')
    || typeof receipt.sourcePath!=='string' || typeof receipt.sha256!=='string'
    || !Number.isSafeInteger(receipt.schemaVersion) || await digest(receipt.databasePath)!==receipt.sha256) throw new Error('Backup digest verification failed');
  return receipt;
}
