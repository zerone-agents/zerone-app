import { writeAnnotation } from './annotations';
import { randomUUID } from 'node:crypto';
import type { TokenUsage } from '@/types';
import type Database from 'better-sqlite3';
import type { PreparedOperation } from '@zerone-agent/agent-sdk/store';
import { StreamGenerationStore } from '../db/stream-generations';
import { lookupReceipt } from './receipts';
import { readState, reachableRecord } from './reads';
import type { GenerationKey } from './types';
import { projectMissingToolResults } from '../agent-client/tool-result-projection';
import type { NormalizedMessageParam } from '@zerone-agent/agent-sdk';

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

/**
 * True once C has committed actual model output (an assistant message, partial
 * or complete) or tool_use/tool_result output — as opposed to the initial user
 * prompt/context commit that precedes the very first HTTP request.
 */
export function hasCommittedModelOrToolOutput(
  db: Database.Database,
  key: GenerationKey,
): boolean {
  const ops = db.prepare(`SELECT j.prepared_json FROM sdk_generation_operations g
    JOIN sdk_operation_journal j ON j.operation_id=g.operation_id AND j.session_id=g.session_id
    WHERE g.app_session_id=? AND g.generation_id=? AND g.state='committed'`)
    .all(key.appSessionId, key.generationId) as Array<{ prepared_json: string | null }>;
  for (const op of ops) {
    if (!op.prepared_json) continue;
    try {
      const parsed = JSON.parse(op.prepared_json) as { payload?: { newRecords?: Array<{ message?: unknown }>; newRecord?: { message?: unknown } } };
      const records = parsed.payload?.newRecords ?? (parsed.payload?.newRecord ? [parsed.payload.newRecord] : []);
      for (const record of records) {
        const msg = record.message as { role?: string; content?: unknown } | undefined;
        if (msg?.role === 'assistant') return true;
        if (Array.isArray(msg?.content) && (msg!.content as Array<{ type?: string }>).some(
          block => block?.type === 'tool_result' || block?.type === 'tool_use',
        )) return true;
      }
    } catch { /* malformed journal cannot prove model output */ }
  }
  return !!db.prepare(`SELECT 1 FROM sdk_generation_records gr
    JOIN sdk_message_records mr ON mr.record_id=gr.record_id
    WHERE gr.app_session_id=? AND gr.generation_id=? AND mr.kind='message'
      AND json_extract(mr.message_json,'$.role')='assistant' LIMIT 1`)
    .get(key.appSessionId, key.generationId);
}

export type GenerationOutcome = 'completed' | 'failed' | 'interrupted';

interface TranscriptRecord {
  recordId: string;
  kind?: string;
  message?: { role?: string; content?: unknown };
}

function parseTranscriptRow(row: { record_id?: string; recordId?: string; kind?: string; message_json?: string; message?: { role?: string; content?: unknown } }): TranscriptRecord | null {
  if (row.message) return { recordId: row.recordId ?? '', kind: row.kind, message: row.message };
  if (!row.message_json) return null;
  try {
    const parsed = JSON.parse(row.message_json) as { role?: string; content?: unknown };
    return { recordId: row.record_id ?? row.recordId ?? '', kind: row.kind, message: parsed };
  } catch { return null; }
}

function readGenerationTranscript(db: Database.Database, key: GenerationKey): TranscriptRecord[] {
  const handed = db.prepare(`SELECT g.record_id, r.kind, r.message_json
    FROM sdk_generation_records g JOIN sdk_message_records r ON r.record_id=g.record_id
    WHERE g.app_session_id=? AND g.generation_id=? ORDER BY g.ordinal`).all(key.appSessionId, key.generationId) as Array<{ record_id: string; kind: string; message_json: string }>;
  if (handed.length > 0) {
    return handed.map(row => parseTranscriptRow(row)).filter((item): item is TranscriptRecord => item !== null);
  }
  const ops = db.prepare(`SELECT j.* FROM sdk_generation_operations g JOIN sdk_operation_journal j ON j.operation_id=g.operation_id AND j.session_id=g.session_id
    LEFT JOIN sdk_operation_receipts r ON r.operation_id=j.operation_id AND r.session_id=j.session_id
    WHERE g.app_session_id=? AND g.generation_id=? ORDER BY r.commit_seq,j.rowid`).all(key.appSessionId, key.generationId) as Array<{ prepared_json: string | null }>;
  const seen = new Set<string>();
  const records: TranscriptRecord[] = [];
  for (const op of ops) {
    if (!op.prepared_json) continue;
    try {
      const prepared = JSON.parse(op.prepared_json) as PreparedOperation;
      const payload = prepared.payload as { newRecords?: Array<{ recordId?: string; kind?: string; message?: { role?: string; content?: unknown } }>; newRecord?: { recordId?: string; kind?: string; message?: { role?: string; content?: unknown } } };
      const list = payload.newRecords ?? (payload.newRecord ? [payload.newRecord] : []);
      for (const record of list) {
        const id = record.recordId ?? '';
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        records.push({ recordId: id, kind: record.kind, message: record.message });
      }
    } catch { /* malformed prepared payload is rejected by verify readiness */ }
  }
  return records;
}

function hasMessageText(message: NormalizedMessageParam | undefined): boolean {
  if (!message) return false;
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content.trim().length > 0;
  if (!Array.isArray(content)) return false;
  return content.some((block) => block && typeof block === 'object'
    && (block as { type?: unknown }).type === 'text'
    && typeof (block as { text?: unknown }).text === 'string'
    && (block as { text: string }).text.trim().length > 0);
}

function hasMessageToolUse(message: NormalizedMessageParam | undefined): boolean {
  if (!message) return false;
  const content = (message as { content?: unknown }).content;
  return Array.isArray(content) && content.some((block) => block && typeof block === 'object'
    && (block as { type?: unknown }).type === 'tool_use');
}

function hasMessageToolResult(message: NormalizedMessageParam | undefined): boolean {
  if (!message) return false;
  const content = (message as { content?: unknown }).content;
  return Array.isArray(content) && content.some((block) => block && typeof block === 'object'
    && (block as { type?: unknown }).type === 'tool_result');
}

/**
 * Completion is a business outcome over the durable transcript, not a synonym
 * for handoff/commit_token. Intermediate progress text next to tool_use is
 * never a final answer; unresolved side-effecting calls block completion.
 */
export function inspectGenerationTranscript(db: Database.Database, key: GenerationKey): {
  hasFinalAnswer: boolean;
  hasAssistantText: boolean;
  hasToolActivity: boolean;
  hasEndEvidence: boolean;
  blockingToolCode?: string;
  hasFailureEvidence: boolean;
  hasInterruptionEvidence: boolean;
} {
  const transcript = readGenerationTranscript(db, key);
  const messages = transcript
    .filter(record => record.kind !== 'summary' && (record.message?.role === 'user' || record.message?.role === 'assistant'))
    .map(record => record.message as NormalizedMessageParam);
  const projection = projectMissingToolResults(messages);
  const blocking = projection.missing.filter(item => item.sideEffect || item.requiresConfirmation);
  const blockingToolCode = blocking.some(item => item.requiresConfirmation)
    ? 'ASK_USER_CONFIRMATION_REQUIRED'
    : blocking.length > 0 ? 'SIDE_EFFECT_RESULT_UNKNOWN' : undefined;
  const last = messages[messages.length - 1];
  const lastIsFinalAssistant = last?.role === 'assistant'
    && hasMessageText(last) && !hasMessageToolUse(last);
  const hasAssistantText = messages.some(message => message.role === 'assistant' && hasMessageText(message));
  const hasToolActivity = messages.some(message => hasMessageToolUse(message) || hasMessageToolResult(message));
  // Restart reconciliation records one exact generic marker for uncommitted
  // generations; that alone is not failure/truncation. Real stream errors,
  // including `truncated: {"errorCode":"chat.error.responseInterrupted"}`,
  // must remain durable failure evidence.
  const restartMarker = JSON.stringify({ errorCode: 'chat.error.responseInterrupted' });
  const endEvidence = db.prepare('SELECT stream_end_evidence FROM stream_generations WHERE session_id=? AND generation_id=?')
    .pluck().get(key.appSessionId, key.generationId) as string | null | undefined;
  const hasInterruptionEvidence = endEvidence === 'interrupted';
  const hasFailureEvidence = endEvidence === 'failed' || !!db.prepare(`SELECT 1 FROM session_runtime_events
    WHERE app_session_id=? AND generation_id=? AND kind='error'
      AND content != ? LIMIT 1`).get(key.appSessionId, key.generationId, restartMarker);
  return {
    // Text alone is never proof of completion: a drained/crashed half answer can
    // have identical text to a complete frame. Require durable normal-end proof.
    hasFinalAnswer: lastIsFinalAssistant && endEvidence === 'completed' && !blockingToolCode && !hasFailureEvidence && !hasInterruptionEvidence,
    hasAssistantText,
    hasToolActivity,
    hasEndEvidence: endEvidence === 'completed' || endEvidence === 'failed' || endEvidence === 'interrupted',
    blockingToolCode,
    hasFailureEvidence,
    hasInterruptionEvidence,
  };
}

function resolveGenerationOutcome(db: Database.Database, key: GenerationKey, requested?: GenerationOutcome): GenerationOutcome {
  if (requested === 'failed') return 'failed';
  const row = db.prepare('SELECT stop_intent, business_outcome FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(key.appSessionId, key.generationId) as { stop_intent: string; business_outcome: string } | undefined;
  const transcript = inspectGenerationTranscript(db, key);
  if (row?.business_outcome === 'failed' || transcript.hasFailureEvidence) return 'failed';
  if (requested === 'interrupted' || row?.stop_intent === 'user_cancel' || transcript.hasInterruptionEvidence) return 'interrupted';
  if (transcript.blockingToolCode || !transcript.hasFinalAnswer) return 'interrupted';
  return 'completed';
}

export function finalizeGeneration(
  db:Database.Database,
  key:GenerationKey,
  usage?:TokenUsage,
  requestedOutcome?: GenerationOutcome,
):void {
  const row=db.prepare('SELECT terminal_seq,commit_token FROM stream_generations WHERE session_id=? AND generation_id=?').get(key.appSessionId,key.generationId) as {terminal_seq:number|null;commit_token:string|null}|undefined;
  if(!row||row.terminal_seq===null) throw new Error('generation not terminal');
  const outcome = resolveGenerationOutcome(db, key, requestedOutcome);
  new StreamGenerationStore(db).commitGenerationReferences({sessionId:key.appSessionId,generationId:key.generationId,committedThroughSeq:row.terminal_seq,commitToken:row.commit_token??randomUUID()},()=>{
    handoffGeneration(db,key);
    // A handed-off continuation claim is no longer in flight; later stops for a
    // different active turn must never touch or drain it.
    db.prepare(`UPDATE session_continue_claims SET status='completed', updated_at=?
      WHERE session_id=? AND child_generation_id=? AND status='dispatched'`)
      .run(Date.now(), key.appSessionId, key.generationId);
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
): { ready:boolean; reason?:string; hasAssistantAnswer:boolean; hasFinalAnswer:boolean; blockingToolCode?:string; hasFailureEvidence:boolean; hasInterruptionEvidence:boolean } {
  if (db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? AND ended=0').get(key.appSessionId,key.generationId)) {
    return { ready:false, reason:'generation has active producer', hasAssistantAnswer:false, hasFinalAnswer:false, hasFailureEvidence:false, hasInterruptionEvidence:false };
  }
  if (db.prepare('SELECT sealed FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?').pluck().get(key.appSessionId,key.generationId)!==1) {
    return { ready:false, reason:'generation not sealed', hasAssistantAnswer:false, hasFinalAnswer:false, hasFailureEvidence:false, hasInterruptionEvidence:false };
  }
  const ops=db.prepare(`SELECT j.* FROM sdk_generation_operations g JOIN sdk_operation_journal j ON j.operation_id=g.operation_id AND j.session_id=g.session_id
    LEFT JOIN sdk_operation_receipts r ON r.operation_id=j.operation_id AND r.session_id=j.session_id
    WHERE g.app_session_id=? AND g.generation_id=? ORDER BY r.commit_seq,j.rowid`).all(key.appSessionId,key.generationId) as {operation_id:string;session_id:string;fingerprint:string;prepared_json:string|null}[];
  const count=db.prepare('SELECT count(*) FROM sdk_generation_operations WHERE app_session_id=? AND generation_id=?').pluck().get(key.appSessionId,key.generationId);
  if(count!==ops.length) return { ready:false, reason:'generation journal missing', hasAssistantAnswer:false, hasFinalAnswer:false, hasFailureEvidence:false, hasInterruptionEvidence:false };
  for(const op of ops){
    const result=lookupReceipt(db,op.session_id,op.operation_id);
    if(result.status!=='committed'||result.receipt.fingerprint!==op.fingerprint) return { ready:false, reason:'generation receipt missing or mismatched', hasAssistantAnswer:false, hasFinalAnswer:false, hasFailureEvidence:false, hasInterruptionEvidence:false };
    if(!op.prepared_json) return { ready:false, reason:'generation prepared payload missing before handoff', hasAssistantAnswer:false, hasFinalAnswer:false, hasFailureEvidence:false, hasInterruptionEvidence:false };
  }
  const transcript=inspectGenerationTranscript(db,key);
  const complete=transcript.hasFinalAnswer && !transcript.blockingToolCode && !transcript.hasFailureEvidence && !transcript.hasInterruptionEvidence;
  return {
    ready:true,
    hasAssistantAnswer:complete,
    hasFinalAnswer:transcript.hasFinalAnswer,
    blockingToolCode:transcript.blockingToolCode,
    hasFailureEvidence:transcript.hasFailureEvidence,
    hasInterruptionEvidence:transcript.hasInterruptionEvidence,
  };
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
