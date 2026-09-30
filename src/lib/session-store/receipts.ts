import type Database from 'better-sqlite3';
import { OperationConflictError, type OperationLookup, type OperationReceipt, type PreparedOperation } from '@zerone-agent/agent-sdk/store';

export function lookupReceipt(db:Database.Database,sid:string,opId:string):OperationLookup {
  const row=db.prepare('SELECT recycled,receipt_json FROM sdk_operation_receipts WHERE session_id=? AND operation_id=?').get(sid,opId) as {recycled:number;receipt_json:string}|undefined;
  return !row?{status:'not-committed'}:row.recycled?{status:'recycled'}:{status:'committed',receipt:JSON.parse(row.receipt_json)};
}

export function deduplicate(db:Database.Database,p:PreparedOperation):OperationReceipt|null {
  const row=db.prepare('SELECT fingerprint,recycled,receipt_json FROM sdk_operation_receipts WHERE session_id=? AND operation_id=?').get(p.sessionId,p.operationId) as {fingerprint:string;recycled:number;receipt_json:string}|undefined;
  if(!row) return null;
  if(row.fingerprint!==p.fingerprint) throw new OperationConflictError('operation already committed with different fingerprint');
  if(row.recycled) throw new OperationConflictError('operation receipt recycled; replay forbidden');
  return JSON.parse(row.receipt_json);
}

export function saveReceipt(db:Database.Database,receipt:OperationReceipt,now:number):void {
  db.prepare('INSERT INTO sdk_operation_receipts (session_id,operation_id,fingerprint,receipt_json,committed_at) VALUES (?,?,?,?,?)')
    .run(receipt.sessionId,receipt.operationId,receipt.fingerprint,JSON.stringify(receipt),now);
}
