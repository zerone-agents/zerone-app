import type Database from 'better-sqlite3';
import { SessionNotFoundError } from '@zerone-agent/agent-sdk';
import { SessionDataInvalidError, type Branch, type MessageRecord, type SessionState } from '@zerone-agent/agent-sdk/store';

export interface SessionRow {
  session_id: string; app_scope_id: string; root_session_id: string;
  parent_session_id: string | null; parent_tool_use_id: string | null;
  metadata_json: string; current_branch_id: string | null; transcript_revision: number | null;
  todos_json: string; created_at: string; updated_at: string; deleted_at: string | null;
}

export function readSessionRow(db: Database.Database, sid: string): SessionRow | undefined {
  return db.prepare('SELECT * FROM sdk_sessions WHERE session_id = ?').get(sid) as SessionRow | undefined;
}

export function readRecord(db: Database.Database, rid: string): MessageRecord | null {
  const row = db.prepare('SELECT * FROM sdk_message_records WHERE record_id = ?').get(rid) as
    {record_id:string; message_id:string; kind:MessageRecord['kind']; actor_json:string; created_at:string; message_json:string} | undefined;
  return row ? { recordId:row.record_id, messageId:row.message_id, kind:row.kind, actor:JSON.parse(row.actor_json), createdAt:row.created_at, message:JSON.parse(row.message_json) } : null;
}

export function requireRecord(db: Database.Database, sid: string, rid: string): MessageRecord {
  const record = readRecord(db, rid);
  if (!record) throw new SessionDataInvalidError(sid, `unknown record: ${rid}`);
  return record;
}

export function reachableRecord(db: Database.Database, sid: string, rid: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sdk_branch_records WHERE session_id=? AND record_id=?
    UNION ALL SELECT 1 FROM sdk_context_refs WHERE session_id=? AND record_id=?
    UNION ALL SELECT 1 FROM sdk_context_segments WHERE session_id=? AND summary_record_id=? LIMIT 1`)
    .get(sid,rid,sid,rid,sid,rid);
}

export function readState(db: Database.Database, sid: string): SessionState | null {
  const row = readSessionRow(db,sid);
  if (!row || row.deleted_at) return null;
  const branches = db.prepare('SELECT * FROM sdk_branches WHERE session_id=? ORDER BY rowid').all(sid) as
    {branch_id:string;created_at:string;created_by_op_id:string|null}[];
  return {
    sessionId:sid, metadata:JSON.parse(row.metadata_json), revision:row.transcript_revision ?? 0,
    currentBranchId:row.current_branch_id ?? '', createdAt:row.created_at, updatedAt:row.updated_at,
    ownership:{rootSessionId:row.root_session_id, ...(row.parent_session_id ? {parentSessionId:row.parent_session_id}:{}), ...(row.parent_tool_use_id ? {parentToolUseId:row.parent_tool_use_id}:{})},
    branches:branches.map(b => {
      const segments = db.prepare('SELECT * FROM sdk_context_segments WHERE session_id=? AND branch_id=? ORDER BY ordinal').all(sid,b.branch_id) as
        {ordinal:number;kind:'records'|'summary';summary_record_id:string;covers_branch_id:string}[];
      return {
        branchId:b.branch_id, createdAt:b.created_at, ...(b.created_by_op_id ? {createdByOpId:b.created_by_op_id}:{}),
        records: db.prepare('SELECT record_id FROM sdk_branch_records WHERE session_id=? AND branch_id=? ORDER BY ordinal').pluck().all(sid,b.branch_id) as string[],
        effective:db.prepare('SELECT record_id FROM sdk_branch_effective WHERE session_id=? AND branch_id=? ORDER BY ordinal').pluck().all(sid,b.branch_id) as string[],
        context:{segments:segments.map(s => {
          const ids=db.prepare('SELECT record_id FROM sdk_context_refs WHERE session_id=? AND branch_id=? AND segment_ordinal=? ORDER BY ordinal').pluck().all(sid,b.branch_id,s.ordinal) as string[];
          return s.kind==='records' ? {kind:'records' as const,recordIds:ids} : {kind:'summary' as const,summaryRecordId:s.summary_record_id,covers:{branchId:s.covers_branch_id,recordIds:ids}};
        })},
      };
    }),
  };
}

export function requireBranch(db: Database.Database, sid:string,bid:string): {state:SessionState;branch:Branch} {
  const state=readState(db,sid);
  if (!state) throw new SessionNotFoundError(sid);
  const branch=state.branches.find(b=>b.branchId===bid);
  if (!branch) throw new SessionDataInvalidError(sid,`unknown branch: ${bid}`);
  return {state,branch};
}
