import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SessionBackupBundle } from './backup-bundle';

/** A fixed source, not a fallback. A pending prepared import never calls this reader. */
export async function readImportSnapshot(db:Database.Database,appSessionId:string,sessionId:string,name:'transcript.json'|'todos.json'):Promise<{configured:false}|{configured:true;value:unknown|null}> {
  const receipt=(db.prepare('SELECT manifest_path,manifest_sha256 FROM sdk_import_sources WHERE app_session_id=? AND session_id=?').get(appSessionId,sessionId)
    ?? db.prepare('SELECT manifest_path,manifest_sha256 FROM sdk_activation_receipt WHERE id=1').get()) as {manifest_path:string;manifest_sha256:string}|undefined;
  if(!receipt) return {configured:false};
  const raw=await readFile(receipt.manifest_path);
  if(createHash('sha256').update(raw).digest('hex')!==receipt.manifest_sha256) throw new Error('Import snapshot manifest changed');
  const manifest=JSON.parse(raw.toString('utf8')) as SessionBackupBundle;
  if(!manifest.sessions.some(session=>session.appSessionId===appSessionId && session.sessionId===sessionId)) throw new Error('Session is not registered in import snapshot');
  const entry=manifest.files.find(file=>file.sessionId===sessionId&&file.name===name);
  if(!entry)throw new Error('Import snapshot file entry is missing');
  if(entry.sha256===null)return {configured:true,value:null};
  const bytes=await readFile(join(/* turbopackIgnore: true */ dirname(receipt.manifest_path),'legacy',sessionId,name));
  if(createHash('sha256').update(bytes).digest('hex')!==entry.sha256)throw new Error('Import snapshot file changed');
  return {configured:true,value:JSON.parse(bytes.toString('utf8'))};
}
