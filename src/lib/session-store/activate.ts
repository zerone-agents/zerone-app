import type Database from 'better-sqlite3';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { readCutoverState } from './cutover';
import { assertCutoverQuiescent, prepareSessionStoreCutover } from './backup';
import { backupSessionBundle, verifySessionBackupBundle } from './backup-bundle';
import { installSessionStoreWriteBarrier } from './write-barrier';
import type { DirectorySyncOptions } from './directory-sync';

export interface ActivationOptions {
  backupParent: string;
  legacyRoot: string;
  /** Must prove supported host exclusivity; absence of database leases alone is insufficient. */
  assertExclusiveStartup(): void;
  directorySync?: DirectorySyncOptions;
}
function assertExclusive(options: ActivationOptions): void {
  const result: unknown = options.assertExclusiveStartup();
  if (result && typeof (result as {then?:unknown}).then === 'function') throw new Error('Startup exclusivity check must be synchronous');
}

/** No server or agent may start until this resolves. Errors never re-enable legacy writes. */
export async function activateSessionStore(db: Database.Database, options: ActivationOptions): Promise<{backupPath:string;alreadyActive:boolean}> {
  assertExclusive(options);
  if(readCutoverState(db)==='active') {
    const backupPath=db.prepare('SELECT backup_path FROM sdk_store_control WHERE id=1').pluck().get() as string|null;
    if(!backupPath || !db.prepare('SELECT 1 FROM sdk_activation_receipt WHERE id=1 AND manifest_path=?').get(backupPath)) throw new Error('Active storage is missing its activation backup receipt');
    installSessionStoreWriteBarrier(db);
    return {backupPath,alreadyActive:true};
  }
  prepareSessionStoreCutover(db);
  const backupPath=await backupSessionBundle(db,options.backupParent,options.legacyRoot,options.directorySync);
  assertExclusive(options);
  const verified=await verifySessionBackupBundle(backupPath,{db,legacyRoot:options.legacyRoot});
  const bytes=await readFile(backupPath);
  if(JSON.stringify(JSON.parse(bytes.toString('utf8')))!==JSON.stringify(verified)) throw new Error('Backup manifest changed before activation');
  const manifestHash=createHash('sha256').update(bytes).digest('hex');
  return db.transaction(()=>{
    assertExclusive(options);
    if(readCutoverState(db)!=='preparing') throw new Error('Cutover state changed before activation');
    assertCutoverQuiescent(db);
    db.prepare('INSERT OR REPLACE INTO sdk_activation_receipt VALUES (1,?,?)').run(backupPath,manifestHash);
    db.prepare("UPDATE sdk_store_control SET cutover_state='active',backup_path=? WHERE id=1 AND cutover_state='preparing'").run(backupPath);
    return {backupPath,alreadyActive:false};
  }).immediate();
}
