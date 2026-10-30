import type Database from 'better-sqlite3';
import type { MessageRecord } from '@zerone-agent/agent-sdk/store';
import type { Message } from '@/types';
import { foldEffectiveHistory, projectHistory } from './history';
import { createSQLiteSessionStore } from './sqlite-store';
import { prepareAppSessionAccess } from './first-access';
import { assertSessionStoreReady } from './cutover';
import { readAnnotation, type MessageAnnotation } from './annotations';
import { readSessionEvents } from './events';
import { StreamGenerationStore } from '../db/stream-generations';
import { requireRecord } from './reads';
import type { MessageIdentity } from './types';

export class HistoryReloadRequired extends Error {}
export type ProjectedMessage = Message & { sources: MessageIdentity[] };

export function projectAppRecords(db:Database.Database,appId:string,sid:string,bid:string,records:MessageRecord[]):ProjectedMessage[] {
  const attributes = new Map(records.map(record => [record.recordId, readAnnotation(db,appId,{sessionId:sid,branchId:bid,messageId:record.messageId,recordId:record.recordId})]));
  const summaries = new Set(records.filter(record => record.kind === 'summary' && db.prepare('SELECT 1 FROM sdk_summary_records WHERE record_id=?').get(record.recordId)).map(record => record.recordId));
  return projectRecordSnapshot(appId,sid,bid,records,attributes,summaries);
}

/** Pure projection: durable retries supply frozen presentation attributes. */
export function projectRecordSnapshot(appId:string,sid:string,bid:string,records:MessageRecord[],attributes:ReadonlyMap<string,MessageAnnotation|undefined>,summaries:ReadonlySet<string>):ProjectedMessage[] {
  const visible=records.filter(record=>(record.kind!=='summary'||summaries.has(record.recordId))&&!attributes.get(record.recordId)?.hidden);
  const recordMap=new Map(records.map(record=>[record.recordId,record]));
  return projectHistory(sid,bid,visible).map(item=>{
    const first=recordMap.get(item.sources[0].recordId)!;
    const blocks=item.blocks.flatMap(content=>typeof content==='string'?[{type:'text' as const,text:content}]:content).map(block=>block.type==='thinking'?{type:'reasoning' as const,reasoning:block.thinking}:block);
    const content=item.kind==='compact'?JSON.stringify([{type:'compact',phase:'end',compacted:true,summary:blocks.filter(block=>block.type==='text').map(block=>'text' in block?block.text:'').join('\n')}])
      :item.blocks.length===1&&typeof item.blocks[0]==='string'?item.blocks[0]:JSON.stringify(blocks);
    const annotations=item.sources.map(source=>attributes.get(source.recordId));
    const feedback=annotations.every(value=>value?.feedback===annotations[0]?.feedback)?annotations[0]?.feedback??null:null;
    return {id:item.sources.length===1?first.recordId:item.id,session_id:appId,role:item.kind==='compact'?'assistant':first.message.role,content,created_at:first.createdAt,sources:item.sources,feedback,sdk_message_id:first.messageId};
  });
}

export async function readAppHistory(db:Database.Database,appId:string,options:{limit?:number;cursor?:string;around?:string}={}) {
  assertSessionStoreReady(db);
  await prepareAppSessionAccess(db, appId);
  const sid=db.prepare('SELECT sdk_session_id FROM chat_sessions WHERE id=?').pluck().get(appId) as string|undefined;
  const store=createSQLiteSessionStore(db,{now:Date.now,authorization:'required',receiptRetentionMs:Infinity});
  const state=sid?await store.loadSession(sid):null;
  if(!state?.branches.length) return {messages:readSessionEvents(db,appId),hasMore:false};
  const bid=state.currentBranchId;
  const branch=state.branches.find(value=>value.branchId===bid)!;
  const {records}=await store.loadHistory(sid!,bid,{includeSuperseded:true});
  const after=await store.loadSession(sid!);
  if(!after||after.revision!==state.revision||after.currentBranchId!==bid) throw new HistoryReloadRequired('History changed; reload');
  // Fold versions at the original message position; keep summary events separate.
  const current=foldEffectiveHistory(records,branch.effective);
  const messages:Message[]=projectAppRecords(db,appId,sid!,bid,current);
  // SDK sequence remains authoritative; revision timestamps never reorder it.
  for(const event of readSessionEvents(db,appId)) {
    const index=messages.findIndex(message=>message.created_at>event.created_at);
    messages.splice(index<0?messages.length:index,0,event);
  }
  let end=messages.length;
  if(options.cursor){
    try {
      const c=JSON.parse(Buffer.from(options.cursor,'base64url').toString()) as {sid:string;bid:string;revision:number;end:number};
      if(c.sid!==sid||c.bid!==bid||c.revision!==state.revision||!Number.isSafeInteger(c.end)||c.end<0||c.end>messages.length) throw new Error();
      end=c.end;
    } catch {throw new HistoryReloadRequired('Stale or invalid history cursor; reload');}
  }
  const limit=options.limit??50;
  let start=Math.max(0,end-limit);
  if(options.around){
    const index=messages.findIndex(message=>message.id===options.around||(message as ProjectedMessage).sources?.some(source=>source.messageId===options.around||source.recordId===options.around));
    if(index<0) return null;
    start=Math.max(0,index-Math.floor(limit/2));end=Math.min(messages.length,start+limit);
  }
  return {messages:messages.slice(start,end),hasMore:start>0,nextCursor:start?Buffer.from(JSON.stringify({sid,bid,revision:state.revision,end:start})).toString('base64url'):undefined};
}

/** Exact immutable records certified by this generation, not current/latest history. */
export function readGenerationMessages(db:Database.Database,appId:string,generationId:string,token:string) {
  return db.transaction(()=>{
    const persisted=new StreamGenerationStore(db).readPersistedGeneration(appId,generationId);
    if(!persisted) return {status:404,body:{error:'Persisted generation not found'}};
    if(persisted.proof.commitToken!==token) return {status:409,body:{error:'Commit token mismatch'}};
    const sid=db.prepare('SELECT sdk_session_id FROM chat_sessions WHERE id=?').pluck().get(appId) as string;
    const rows=db.prepare('SELECT session_id,branch_id,record_id FROM sdk_generation_records WHERE app_session_id=? AND generation_id=? AND session_id=? ORDER BY ordinal').all(appId,generationId,sid) as {session_id:string;branch_id:string;record_id:string}[];
    const messages:Message[]=[];
    // A generation can switch branch during rollback; never group across branches.
    let group:typeof rows=[];
    const flush=()=>{if(group.length) messages.push(...projectAppRecords(db,appId,sid,group[0].branch_id,group.map(row=>requireRecord(db,sid,row.record_id))));group=[];};
    for(const row of rows){if(group.length&&group[0].branch_id!==row.branch_id) flush();group.push(row);}flush();
    messages.push(...readSessionEvents(db,appId,generationId));
    return {status:200,body:{messages,hasMore:false,proof:persisted.proof}};
  })();
}
