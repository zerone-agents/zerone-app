import type Database from 'better-sqlite3';
import { foldEffective, SessionDataInvalidError, type ChangeSet, type ContextRef, type NewRecord } from '@zerone-agent/agent-sdk/store';
import { readSessionRow, requireBranch, requireRecord } from './reads';

function writeContext(db:Database.Database,sid:string,bid:string,context:ContextRef):void {
  db.prepare('DELETE FROM sdk_context_segments WHERE session_id=? AND branch_id=?').run(sid,bid);
  context.segments.forEach((segment,index)=>{
    const summary=segment.kind==='summary';
    if(summary && requireRecord(db,sid,segment.summaryRecordId).kind!=='summary') throw new SessionDataInvalidError(sid,'context summary must reference summary kind');
    // Retain the SDK's semantic summary identity even after a later compact replaces context.
    if(summary) db.prepare('INSERT OR IGNORE INTO sdk_summary_records VALUES (?)').run(segment.summaryRecordId);
    db.prepare('INSERT INTO sdk_context_segments VALUES (?,?,?,?,?,?)').run(sid,bid,index,segment.kind,summary?segment.summaryRecordId:null,summary?segment.covers.branchId:null);
    const ids=summary?segment.covers.recordIds:segment.recordIds;
    ids.forEach((rid,ordinal)=>{
      if(requireRecord(db,sid,rid).kind!=='message') throw new SessionDataInvalidError(sid,'context/covers must reference message kind');
      db.prepare('INSERT INTO sdk_context_refs VALUES (?,?,?,?,?)').run(sid,bid,index,ordinal,rid);
    });
  });
}

function newRecords(db:Database.Database,sid:string,records:NewRecord[],now:string):string[] {
  for(const nr of records){
    if(!nr.recordId || !nr.message.id) throw new SessionDataInvalidError(sid,'recordId and message.id required');
    if(db.prepare('SELECT 1 FROM sdk_message_records WHERE record_id=?').get(nr.recordId)) throw new SessionDataInvalidError(sid,`duplicate recordId: ${nr.recordId}`);
    db.prepare('INSERT INTO sdk_message_records VALUES (?,?,?,?,?,?)').run(nr.recordId,nr.message.id,nr.kind??'message',JSON.stringify(nr.actor),now,JSON.stringify(nr.message));
  }
  return records.map(r=>r.recordId);
}

function createBranch(db:Database.Database,sid:string,bid:string,now:string):void {
  if(!bid) throw new SessionDataInvalidError(sid,'branchId required');
  db.prepare('INSERT INTO sdk_branches (session_id,branch_id,created_at) VALUES (?,?,?)').run(sid,bid,now);
}

function appendLogs(db:Database.Database,sid:string,bid:string,ids:string[]):void {
  const offset=db.prepare('SELECT count(*) FROM sdk_branch_records WHERE session_id=? AND branch_id=?').pluck().get(sid,bid) as number;
  ids.forEach((id,i)=>{requireRecord(db,sid,id);db.prepare('INSERT INTO sdk_branch_records VALUES (?,?,?,?)').run(sid,bid,offset+i,id);});
}

function writeEffective(db:Database.Database,sid:string,bid:string,ids:string[]):void {
  db.prepare('DELETE FROM sdk_branch_effective WHERE session_id=? AND branch_id=?').run(sid,bid);
  ids.forEach((rid,index)=>{
    const rec=requireRecord(db,sid,rid);
    if(rec.kind!=='message' || !db.prepare('SELECT 1 FROM sdk_branch_records WHERE session_id=? AND branch_id=? AND record_id=?').get(sid,bid,rid)) throw new SessionDataInvalidError(sid,'effective must reference a message in branch logs');
    db.prepare('INSERT INTO sdk_branch_effective VALUES (?,?,?,?,?)').run(sid,bid,index,rid,rec.messageId);
  });
}

/** Mechanical SQL application only: SDK supplies every domain transformation. */
export function applyChangeSetSQL(db:Database.Database,sid:string,cs:ChangeSet,now:string):void {
  let bid:string;
  let patch:Record<string,unknown>={};
  switch(cs.kind){
    case 'checkpoint': case 'compact': {
      bid=cs.branchId;
      if(!db.prepare('SELECT 1 FROM sdk_branches WHERE session_id=? AND branch_id=?').get(sid,bid)) createBranch(db,sid,bid,now);
      const previous=requireBranch(db,sid,bid).branch;
      const ids=newRecords(db,sid,cs.newRecords,now);
      appendLogs(db,sid,bid,ids);
      const logs=[...previous.records,...ids];
      writeEffective(db,sid,bid,foldEffective(logs,r=>requireRecord(db,sid,r),sid));
      writeContext(db,sid,bid,cs.context??{segments:[...previous.context.segments,...(ids.length?[{kind:'records' as const,recordIds:ids}]:[])]});
      if(cs.kind==='checkpoint') patch=cs.metadataPatch??{};
      break;
    }
    case 'append': {
      bid=cs.branchId;
      const {branch}=requireBranch(db,sid,bid);
      const ids=newRecords(db,sid,cs.newRecords,now);
      appendLogs(db,sid,bid,ids);
      writeEffective(db,sid,bid,[...branch.effective,...ids]);
      if(cs.contextAppend) writeContext(db,sid,bid,{segments:[...branch.context.segments,{kind:'records',recordIds:ids}]});
      break;
    }
    case 'revise': {
      bid=cs.branchId;
      const {branch}=requireBranch(db,sid,bid);
      const index=branch.effective.findIndex(r=>requireRecord(db,sid,r).messageId===cs.messageId);
      if(index<0 || cs.newRecord.message.id!==cs.messageId) throw new SessionDataInvalidError(sid,'revise target messageId mismatch');
      const ids=newRecords(db,sid,[cs.newRecord],now);
      appendLogs(db,sid,bid,ids);branch.effective[index]=ids[0];
      writeEffective(db,sid,bid,branch.effective);writeContext(db,sid,bid,cs.contextUpdate);break;
    }
    case 'rollback': {
      requireBranch(db,sid,cs.fromBranchId);bid=cs.newBranchId;createBranch(db,sid,bid,now);
      appendLogs(db,sid,bid,cs.records);writeEffective(db,sid,bid,cs.effective);writeContext(db,sid,bid,cs.context);break;
    }
    case 'branch-switch': bid=cs.toBranchId;requireBranch(db,sid,bid);break;
    case 'fork': {
      if(cs.newSessionId!==sid) throw new SessionDataInvalidError(sid,'fork target mismatch');
      requireBranch(db,cs.source.sessionId,cs.source.branchId);
      bid=cs.source.branchId;createBranch(db,sid,bid,now);
      appendLogs(db,sid,bid,cs.records);writeEffective(db,sid,bid,cs.effective);writeContext(db,sid,bid,cs.context);patch=cs.metadata;break;
    }
    case 'import': {
      bid=cs.branchId;createBranch(db,sid,bid,now);
      const ids=newRecords(db,sid,cs.newRecords,now);appendLogs(db,sid,bid,ids);
      writeEffective(db,sid,bid,cs.effective);writeContext(db,sid,bid,cs.context);patch=cs.metadata;
      if(cs.todos) db.prepare('UPDATE sdk_sessions SET todos_json=?,todos_updated_at=? WHERE session_id=?').run(JSON.stringify(cs.todos),now,sid);
      break;
    }
  }
  const row=readSessionRow(db,sid)!;
  const current=(cs.kind==='rollback'||cs.kind==='branch-switch'||cs.kind==='fork'||cs.kind==='import')?bid:row.current_branch_id??bid;
  const count=db.prepare('SELECT count(*) FROM sdk_branch_effective WHERE session_id=? AND branch_id=?').pluck().get(sid,current);
  const metadata={...JSON.parse(row.metadata_json),...patch,id:sid,messageCount:count,updatedAt:now};
  const revision=cs.kind==='import' && cs.initialRevision!==undefined?cs.initialRevision:(row.transcript_revision??0)+1;
  if(!Number.isSafeInteger(revision)||revision<0) throw new SessionDataInvalidError(sid,'invalid revision');
  db.prepare('UPDATE sdk_sessions SET current_branch_id=?,transcript_revision=?,metadata_json=?,updated_at=? WHERE session_id=?').run(current,revision,JSON.stringify(metadata),now,sid);
}

export function deleteSessionData(db:Database.Database,sid:string,now:string):void {
  db.prepare('UPDATE sdk_sessions SET current_branch_id=NULL,transcript_revision=NULL,metadata_json=\'{}\',todos_json=\'[]\',deleted_at=?,updated_at=? WHERE session_id=?').run(now,now,sid);
  db.prepare('DELETE FROM sdk_generation_records WHERE session_id=?').run(sid);
  db.prepare('DELETE FROM message_annotations WHERE session_id=?').run(sid);
  db.prepare('DELETE FROM sdk_branches WHERE session_id=?').run(sid);
  db.exec(`DELETE FROM sdk_message_records WHERE
    NOT EXISTS (SELECT 1 FROM sdk_branch_records b WHERE b.record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_branch_effective e WHERE e.record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_context_refs c WHERE c.record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_context_segments s WHERE s.summary_record_id=sdk_message_records.record_id)
    AND NOT EXISTS (SELECT 1 FROM sdk_generation_records g WHERE g.record_id=sdk_message_records.record_id)`);
}
