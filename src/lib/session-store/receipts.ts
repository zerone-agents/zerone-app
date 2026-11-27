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
  // v4 conformance requires dedup acknowledgement even after query reports recycled.
  // Keep the compact receipt (no body), never re-apply the operation.
  return JSON.parse(row.receipt_json);
}

export function getCommitUpperBound(db:Database.Database):number {
  return db.prepare('SELECT coalesce(max(commit_seq),0) FROM sdk_operation_receipts').pluck().get() as number;
}

export function advanceRecyclingWatermark(db:Database.Database,toSeq:number):void {
  db.transaction(()=>{
    if(!Number.isSafeInteger(toSeq)||toSeq<0||toSeq>getCommitUpperBound(db)) throw new Error('watermark exceeds commit upper bound or is invalid');
    const pending=db.prepare(`SELECT 1 FROM sdk_operation_receipts r
      LEFT JOIN sdk_operation_journal j ON j.session_id=r.session_id AND j.operation_id=r.operation_id
      LEFT JOIN sdk_generation_operations g ON g.session_id=r.session_id AND g.operation_id=r.operation_id
      WHERE r.commit_seq<=? AND (j.state IN ('prepared','committed') OR g.state IN ('prepared','committed')) LIMIT 1`).get(toSeq);
    if(pending) throw new Error('watermark blocked by pending handoff');
    db.prepare('UPDATE sdk_store_control SET recycling_watermark=max(recycling_watermark,?) WHERE id=1').run(toSeq);
  }).immediate();
}

export function recycleReceipts(db:Database.Database,now:number,retentionMs:number):void {
  if(retentionMs===Infinity) return;
  if(!Number.isFinite(retentionMs)||retentionMs<0) throw new Error('invalid receipt retention');
  db.prepare(`UPDATE sdk_operation_receipts SET recycled=1 WHERE recycled=0
    AND committed_at<? AND commit_seq<=(SELECT recycling_watermark FROM sdk_store_control WHERE id=1)`)
    .run(now-retentionMs);
}

export function saveReceipt(db:Database.Database,receipt:OperationReceipt,now:number):void {
  db.prepare('INSERT INTO sdk_operation_receipts (session_id,operation_id,fingerprint,receipt_json,committed_at) VALUES (?,?,?,?,?)')
    .run(receipt.sessionId,receipt.operationId,receipt.fingerprint,JSON.stringify(receipt),now);
}
