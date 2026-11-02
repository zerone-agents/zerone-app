import {randomUUID} from 'node:crypto';
import type Database from 'better-sqlite3';
import {WriteCoordinator,prepareOperation,type PreparedOperation} from '@zerone-agent/agent-sdk/store';
import {acquireRootLease,releaseRootLease} from './leases';
import {createSQLiteSessionStore} from './sqlite-store';
import {createOperationJournal,handoffStandaloneOperation} from './journal';
import {lookupReceipt} from './receipts';

/** Freeze this scope before yielding; unresolved dispatches are never discarded. */
export async function purgeSDKScope(db:Database.Database,appSessionId:string):Promise<void>{
  const resume = new Map<string, PreparedOperation>();
  const grants=db.transaction(()=>{
    if(db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND ended=0').get(appSessionId)) throw new Error('SDK producer is still pending');
    const resuming = !!db.prepare('SELECT 1 FROM sdk_deleted_scopes WHERE app_scope_id=?').get(appSessionId);
    const pending=db.prepare(`SELECT operation_id,session_id,fingerprint,prepared_json,generation_id FROM sdk_operation_journal WHERE
      (app_session_id=? OR session_id IN (SELECT session_id FROM sdk_sessions WHERE app_scope_id=?) OR session_id IN (SELECT session_id FROM sdk_session_bindings WHERE app_session_id=?)) AND state NOT IN ('handed-off','cancelled')`).all(appSessionId,appSessionId,appSessionId) as {operation_id:string;session_id:string;fingerprint:string;prepared_json:string|null;generation_id:string|null}[];
    for(const operation of pending){
      const result=lookupReceipt(db,operation.session_id,operation.operation_id);
      if (resuming && result.status === 'not-committed' && operation.generation_id === null && operation.prepared_json) {
        const prepared: PreparedOperation = JSON.parse(operation.prepared_json);
        const root = db.prepare('SELECT 1 FROM sdk_session_bindings WHERE app_session_id=? AND session_id=? AND root_session_id=?')
          .get(appSessionId, operation.session_id, operation.session_id);
        if (root && prepared.kind === 'delete' && prepared.payload.cascadeOwned === true &&
            prepared.sessionId === operation.session_id && prepared.operationId === operation.operation_id &&
            prepared.fingerprint === operation.fingerprint && !resume.has(prepared.sessionId)) {
          resume.set(prepared.sessionId, prepared);
          continue;
        }
      }
      if(result.status!=='committed'||result.receipt.fingerprint!==operation.fingerprint) throw new Error('Pending SDK operation requires recovery before purge');
    }
    const roots=db.prepare(`SELECT DISTINCT b.root_session_id FROM sdk_session_bindings b
      LEFT JOIN sdk_sessions s ON s.session_id=b.root_session_id
      WHERE b.app_session_id=? AND s.deleted_at IS NULL ORDER BY b.root_session_id`).pluck().all(appSessionId) as string[];
    const held=roots.map(root=>acquireRootLease(db,root,randomUUID(),300000,Date.now));
    db.prepare('INSERT OR IGNORE INTO sdk_deleted_scopes VALUES (?,?)').run(appSessionId,Date.now());
    return held;
  }).immediate();
  try {
    const store=createSQLiteSessionStore(db,{now:Date.now,authorization:'required',receiptRetentionMs:Infinity});
    for(const grant of grants){
      const coordinator=new WriteCoordinator({store,journal:createOperationJournal(db),fencing:{identity:grant.auth}});
      const prepared=resume.get(grant.rootSessionId) ?? prepareOperation(grant.rootSessionId,{kind:'delete',cascadeOwned:true});
      await coordinator.retry(grant.rootSessionId,prepared);
      handoffStandaloneOperation(db,prepared);
    }
    db.transaction(()=>{
      db.prepare(`UPDATE sdk_operation_journal SET state='cancelled',prepared_json=NULL WHERE app_session_id=?
        OR session_id IN (SELECT session_id FROM sdk_sessions WHERE app_scope_id=?)`).run(appSessionId,appSessionId);
      db.prepare("UPDATE sdk_generation_operations SET state='cancelled' WHERE app_session_id=?").run(appSessionId);
      db.prepare('DELETE FROM sdk_generation_records WHERE app_session_id=?').run(appSessionId);
      db.prepare(`INSERT INTO sdk_imports VALUES (?,'','','','{}','deleted',NULL)
        ON CONFLICT(app_session_id) DO UPDATE SET state='deleted',manifest_json='{}',report_json=NULL`).run(appSessionId);
    }).immediate();
  } finally {for(const grant of grants) releaseRootLease(db,grant);}
}
