import { writeAnnotation } from './annotations';
import { randomUUID } from 'node:crypto';
import type { TokenUsage } from '@/types';
import type Database from 'better-sqlite3';
import type { PreparedOperation } from '@zerone-agent/agent-sdk/store';
import { StreamGenerationStore } from '../db/stream-generations';
import { lookupReceipt } from './receipts';
import { readState, reachableRecord } from './reads';
import type { GenerationKey } from './types';

export function recordProducerStart(db:Database.Database,key:GenerationKey,id:string):void {
  db.transaction(()=>{
    if(!id) throw new Error('producer ID required');
    db.prepare('INSERT OR IGNORE INTO sdk_generation_control (app_session_id,generation_id) VALUES (?,?)').run(key.appSessionId,key.generationId);
    if(db.prepare('SELECT sealed FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?').pluck().get(key.appSessionId,key.generationId)) throw new Error('generation sealed');
    if(db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? AND producer_id=?').get(key.appSessionId,key.generationId,id)) throw new Error('producer identity reused');
    db.prepare('INSERT INTO sdk_generation_producers (app_session_id,generation_id,producer_id) VALUES (?,?,?)').run(key.appSessionId,key.generationId,id);
  }).immediate();
}

export function recordProducerEnd(db:Database.Database,key:GenerationKey,id:string):void {
  const result=db.prepare('UPDATE sdk_generation_producers SET ended=1 WHERE app_session_id=? AND generation_id=? AND producer_id=?').run(key.appSessionId,key.generationId,id);
  if(!result.changes) throw new Error('unknown producer');
}

function assertNoProducers(db:Database.Database,key:GenerationKey):void {
  if(db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? AND ended=0').get(key.appSessionId,key.generationId)) throw new Error('generation has active producer');
}

export function sealGeneration(db:Database.Database,key:GenerationKey):void {
  db.transaction(()=>{
    assertNoProducers(db,key);
    if(!db.prepare('UPDATE sdk_generation_control SET sealed=1 WHERE app_session_id=? AND generation_id=?').run(key.appSessionId,key.generationId).changes) throw new Error('unknown generation');
  }).immediate();
}

export function finalizeGeneration(
  db:Database.Database,
  key:GenerationKey,
  usage?:TokenUsage,
  outcome: 'completed' | 'failed' = 'completed',
):void {
  const row=db.prepare('SELECT terminal_seq,commit_token FROM stream_generations WHERE session_id=? AND generation_id=?').get(key.appSessionId,key.generationId) as {terminal_seq:number|null;commit_token:string|null}|undefined;
  if(!row||row.terminal_seq===null) throw new Error('generation not terminal');
  new StreamGenerationStore(db).commitGenerationReferences({sessionId:key.appSessionId,generationId:key.generationId,committedThroughSeq:row.terminal_seq,commitToken:row.commit_token??randomUUID()},()=>{
    handoffGeneration(db,key);
    const timing = db.prepare('SELECT started_at,terminal_at FROM stream_generations WHERE session_id=? AND generation_id=?').get(key.appSessionId,key.generationId) as {started_at:number;terminal_at:number|null};
    if (timing.terminal_at !== null) {
      // Compact splits display groups: attach the whole turn to its final assistant.
      const records = db.prepare(`SELECT g.session_id,g.branch_id,g.record_id,r.message_id
        FROM sdk_generation_records g JOIN sdk_message_records r ON r.record_id=g.record_id
        JOIN chat_sessions c ON c.id=g.app_session_id AND c.sdk_session_id=g.session_id
        WHERE g.app_session_id=? AND g.generation_id=? AND r.kind='message'
        AND json_extract(r.message_json,'$.role')='assistant' ORDER BY g.ordinal DESC LIMIT 1`).all(key.appSessionId,key.generationId) as {session_id:string;branch_id:string;record_id:string;message_id:string}[];
      for (const r of records) writeAnnotation(db,key.appSessionId,{sessionId:r.session_id,branchId:r.branch_id,recordId:r.record_id,messageId:r.message_id},{durationMs:Math.max(0,timing.terminal_at-timing.started_at), ...(usage ? {tokenUsage:usage} : {})});
    }
  }, outcome);
}

/** Inspect durable SDK receipt proof without mutating generation state. */
export function verifyGenerationHandoff(
  db:Database.Database,
  key:GenerationKey,
): { ready:boolean; reason?:string; hasAssistantAnswer:boolean } {
  if (db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? AND ended=0').get(key.appSessionId,key.generationId)) {
    return { ready:false, reason:'generation has active producer', hasAssistantAnswer:false };
  }
  if (db.prepare('SELECT sealed FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?').pluck().get(key.appSessionId,key.generationId)!==1) {
    return { ready:false, reason:'generation not sealed', hasAssistantAnswer:false };
  }
  const ops=db.prepare(`SELECT j.* FROM sdk_generation_operations g JOIN sdk_operation_journal j ON j.operation_id=g.operation_id AND j.session_id=g.session_id
    LEFT JOIN sdk_operation_receipts r ON r.operation_id=j.operation_id AND r.session_id=j.session_id
    WHERE g.app_session_id=? AND g.generation_id=? ORDER BY r.commit_seq,j.rowid`).all(key.appSessionId,key.generationId) as {operation_id:string;session_id:string;fingerprint:string;prepared_json:string|null}[];
  const count=db.prepare('SELECT count(*) FROM sdk_generation_operations WHERE app_session_id=? AND generation_id=?').pluck().get(key.appSessionId,key.generationId);
  if(count!==ops.length) return { ready:false, reason:'generation journal missing', hasAssistantAnswer:false };
  let hasAssistantAnswer=false;
  for(const op of ops){
    const result=lookupReceipt(db,op.session_id,op.operation_id);
    if(result.status!=='committed'||result.receipt.fingerprint!==op.fingerprint) return { ready:false, reason:'generation receipt missing or mismatched', hasAssistantAnswer:false };
    if(!op.prepared_json) return { ready:false, reason:'generation prepared payload missing before handoff', hasAssistantAnswer:false };
    const p=JSON.parse(op.prepared_json) as PreparedOperation;
    const payload=p.payload as {newRecords?: Array<{kind?:string;message?:{role?:string;content?:unknown}}>;newRecord?:{kind?:string;message?:{role?:string;content?:unknown}}};
    const records=payload.newRecords ?? (payload.newRecord?[payload.newRecord]:[]);
    for (const record of records) {
      if (record.kind === 'summary' || record.message?.role !== 'assistant') continue;
      const content = record.message.content;
      const text = typeof content === 'string' ? content
        : Array.isArray(content) ? content.map((block: unknown) => (
          block && typeof block === 'object' && (block as {type?:unknown}).type === 'text'
            && typeof (block as {text?:unknown}).text === 'string'
            ? (block as {text:string}).text : ''
        )).join('') : '';
      if (text.trim().length > 0) { hasAssistantAnswer=true; break; }
    }
  }
  return { ready:true, hasAssistantAnswer };
}

/** Background runs have no UI stream terminal, but require the same receipt proof. */
export function finalizeBackgroundGeneration(db:Database.Database,key:GenerationKey):void {
  db.transaction(()=>{
    const row=db.prepare('SELECT terminal_at,settled_at FROM sdk_background_generations WHERE scope_id=? AND generation_id=?').get(key.appSessionId,key.generationId) as {terminal_at:number|null;settled_at:number|null}|undefined;
    if(!row||row.terminal_at===null) throw new Error('background generation not terminal');
    if(row.settled_at!==null) return;
    handoffGeneration(db,key);
    db.prepare('UPDATE sdk_background_generations SET settled_at=? WHERE scope_id=? AND generation_id=?').run(Date.now(),key.appSessionId,key.generationId);
  }).immediate();
}

/** Caller owns the transaction containing both references and terminal state. */
function handoffGeneration(db:Database.Database,key:GenerationKey):void {
    assertNoProducers(db,key);
    if(db.prepare('SELECT sealed FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?').pluck().get(key.appSessionId,key.generationId)!==1) throw new Error('generation not sealed');
    const ops=db.prepare(`SELECT j.* FROM sdk_generation_operations g JOIN sdk_operation_journal j ON j.operation_id=g.operation_id AND j.session_id=g.session_id
      LEFT JOIN sdk_operation_receipts r ON r.operation_id=j.operation_id AND r.session_id=j.session_id
      WHERE g.app_session_id=? AND g.generation_id=? ORDER BY r.commit_seq,j.rowid`).all(key.appSessionId,key.generationId) as {operation_id:string;session_id:string;fingerprint:string;prepared_json:string|null}[];
    const count=db.prepare('SELECT count(*) FROM sdk_generation_operations WHERE app_session_id=? AND generation_id=?').pluck().get(key.appSessionId,key.generationId);
    if(count!==ops.length) throw new Error('generation journal missing');
    const emitted=new Set<string>();let ordinal=0;
    for(const op of ops){
      const result=lookupReceipt(db,op.session_id,op.operation_id);
      if(result.status!=='committed'||result.receipt.fingerprint!==op.fingerprint) throw new Error('generation receipt missing or mismatched');
      if(!op.prepared_json) throw new Error('generation prepared payload missing before handoff');
      const p=JSON.parse(op.prepared_json) as PreparedOperation;
      const payload=p.payload;
      const records='newRecords' in payload?payload.newRecords.map(r=>r.recordId):'newRecord' in payload?[payload.newRecord.recordId]:[];
      const state=readState(db,p.sessionId);
      const bid='branchId' in payload?payload.branchId:state?.currentBranchId;
      for(const id of records){
        if(!state||!bid||!reachableRecord(db,p.sessionId,id)) throw new Error('generation record missing');
        if(emitted.has(id)) continue;emitted.add(id);
        db.prepare('INSERT INTO sdk_generation_records VALUES (?,?,?,?,?,?)').run(key.appSessionId,key.generationId,ordinal++,p.sessionId,bid,id);
      }
      db.prepare("UPDATE sdk_operation_journal SET state='handed-off',prepared_json=NULL WHERE operation_id=?").run(op.operation_id);
      db.prepare(`UPDATE sdk_generation_operations SET state='handed-off',commit_seq=(SELECT commit_seq FROM sdk_operation_receipts WHERE session_id=? AND operation_id=?)
        WHERE app_session_id=? AND generation_id=? AND operation_id=?`).run(op.session_id,op.operation_id,key.appSessionId,key.generationId,op.operation_id);
    }
}
