import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { canonicalJSON, SessionDataInvalidError, type PreparedOperation, type OperationReceipt, type ImportReport } from '@zerone-agent/agent-sdk/store';
import type { SyncChanges } from '../sync/v2/changes';

export interface LegacyRow { id:string; role:string; content:string; sdk_message_id:string|null; hidden:number; feedback:string|null }
export interface ImportManifest {
  operationId:string; fingerprint:string; sessionId:string; appSessionId:string;
  rows:Array<{id:string; hash:string; recordId:string|null; messageId:string|null; hidden:boolean; feedback:string|null}>;
}
export function manifestDigest(value:unknown):string {return createHash('sha256').update(canonicalJSON(value)).digest('hex');}
export function legacyRows(db:Database.Database,id:string):LegacyRow[] {
  return db.prepare('SELECT id,role,content,sdk_message_id,hidden,feedback FROM messages WHERE session_id=? ORDER BY rowid').all(id) as LegacyRow[];
}
export function makeImportManifest(db:Database.Database,appSessionId:string,p:PreparedOperation):ImportManifest {
  if(p.kind!=='import'||p.payload.kind!=='import') throw new Error('Expected import operation');
  const cs=p.payload,rows=legacyRows(db,appSessionId);
  const counts=new Map<string|null,number>();
  for(const row of rows)counts.set(row.sdk_message_id,(counts.get(row.sdk_message_id)??0)+1);
  const byMessage=new Map(cs.newRecords.map(r=>[r.message.id,r]));
  return {operationId:p.operationId,fingerprint:p.fingerprint,sessionId:p.sessionId,appSessionId,
    rows:rows.map(row=>{
      // Never infer identity from text alone; ambiguous or compacted rows stay in the archive.
      const candidate=row.sdk_message_id?byMessage.get(row.sdk_message_id):undefined;
      const record=candidate&&counts.get(row.sdk_message_id)===1&&row.role===candidate.message.role&&
        row.content===(typeof candidate.message.content==='string'?candidate.message.content:JSON.stringify(candidate.message.content))?candidate:undefined;
      return {id:row.id,hash:manifestDigest(row),recordId:record?.recordId??null,messageId:record?.message.id??null,hidden:!!row.hidden,feedback:row.feedback};
    })};
}

/** Runs after receipt insertion, inside the same SDK commit transaction. */
export function activateImportManifest(db:Database.Database,p:PreparedOperation,receipt:OperationReceipt,changes:SyncChanges):void {
  if(p.kind!=='import') return;
  if(p.payload.kind!=='import') throw new SessionDataInvalidError(p.sessionId,'import payload mismatch');
  const row=db.prepare('SELECT * FROM sdk_imports WHERE session_id=? AND operation_id=?').get(p.sessionId,p.operationId) as
    {app_session_id:string;manifest_json:string;manifest_hash:string;state:string}|undefined;
  if(!row) return; // SDK-only imports have no App migration state to activate.
  const manifest=JSON.parse(row.manifest_json) as ImportManifest;
  const fail=()=>{throw new SessionDataInvalidError(p.sessionId,'import manifest mismatch');};
  if(row.state==='deleted'||manifestDigest(manifest)!==row.manifest_hash||manifest.operationId!==p.operationId||manifest.fingerprint!==p.fingerprint||manifest.sessionId!==p.sessionId||manifest.appSessionId!==row.app_session_id) fail();
  const current=legacyRows(db,row.app_session_id);
  if(current.length!==manifest.rows.length||current.some((r,i)=>r.id!==manifest.rows[i].id||manifestDigest(r)!==manifest.rows[i].hash)) fail();
  for(const entry of manifest.rows) {
    if(!entry.recordId) continue;
    db.prepare(`INSERT INTO message_annotations VALUES (?,?,?,?,?,?)`).run(p.sessionId,p.payload.branchId,entry.messageId,entry.recordId,'',JSON.stringify({hidden:entry.hidden,...(['positive','negative'].includes(entry.feedback??'')?{feedback:entry.feedback}:{})}));
  }
  const report:ImportReport={status:'imported',sessionId:p.sessionId,operationId:p.operationId,revision:receipt.revision??0,messageCount:p.payload.effective.length,todoCount:p.payload.todos?.length??0};
  db.prepare("UPDATE sdk_imports SET state='imported',report_json=? WHERE app_session_id=?").run(JSON.stringify(report),row.app_session_id);
  changes.completeImport(row.app_session_id);
}
