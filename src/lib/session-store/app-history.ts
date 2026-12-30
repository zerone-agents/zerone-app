import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import type { MessageRecord } from '@zerone-agent/agent-sdk/store';
import type { Message } from '@/types';
import { foldEffectiveHistory, orderHistoryForDisplay, projectHistory } from './history';
import { indexHistoryPage } from './history-page-index';
import { prepareAppSessionAccess } from './first-access';
import { assertSessionStoreReady } from './cutover';
import { readAnnotation, type MessageAnnotation } from './annotations';
import { readSessionEventEntries } from './events';
import { attachInputReceipts, historyEventOrder, readRecoveredInputs } from './input-recovery';
import { StreamGenerationStore } from '../db/stream-generations';
import { requireRecord } from './reads';
import type { MessageIdentity } from './types';
import { readInlineCompactRecordIds } from './history-compaction';
import { groupRuntimeEvents, interleaveRuntimeEvents, runtimeEventGroupId } from './history-runtime-events';
import { readCronOwnedRecordIds, stripCronSourcePrefixFromContent } from '../cron/source-tag-display';

export class HistoryReloadRequired extends Error {}
export type ProjectedMessage = Message & { sources: MessageIdentity[] };

function recordBlocks(record: MessageRecord): unknown[] {
  const content=record.message.content;
  const sourceBlocks=typeof content==='string'?[{type:'text' as const,text:content}]:content;
  return record.kind==='summary'
    ?[{type:'compact' as const,phase:'end' as const,compacted:true,summary:sourceBlocks.filter(block=>block.type==='text').map(block=>'text' in block?block.text:'').join('\n')}]
    :sourceBlocks.map(block=>block.type==='thinking'?{type:'reasoning' as const,reasoning:block.thinking}:block);
}

export function projectAppRecords(db:Database.Database,appId:string,sid:string,bid:string,records:MessageRecord[],inlineSummaryIds:ReadonlySet<string>=readInlineCompactRecordIds(db,sid,bid)):ProjectedMessage[] {
  const userRecords = records.filter(record => record.kind === 'message' && record.message.role === 'user').map(record => record.recordId);
  const cronRecords = readCronOwnedRecordIds(db, appId, sid, userRecords);
  // Display projection only: SDK records and the model-facing transcript keep
  // the complete Cron delivery prefix.
  const displayRecords = cronRecords.size ? records.map(record => cronRecords.has(record.recordId) && record.kind === 'message' && record.message.role === 'user'
    ? { ...record, message: { ...record.message, content: stripCronSourcePrefixFromContent(record.message.content) } }
    : record) : records;
  const attributes = new Map(displayRecords.map(record => [record.recordId, readAnnotation(db,appId,{sessionId:sid,branchId:bid,messageId:record.messageId,recordId:record.recordId})]));
  const summaries = new Set(displayRecords.filter(record => record.kind === 'summary' && db.prepare('SELECT 1 FROM sdk_summary_records WHERE record_id=?').get(record.recordId)).map(record => record.recordId));
  return projectRecordSnapshot(appId,sid,bid,displayRecords,attributes,summaries,inlineSummaryIds).map(message=>{
    const boundary=message.sources.findLastIndex(source=>summaries.has(source.recordId));
    if(boundary<0)return message;
    // A provider sample from before the last successful compact no longer
    // describes this context. Keep this current UI policy outside the frozen
    // snapshot projector: existing outbox payloads must replay byte-for-byte.
    const tokenUsage=message.sources.slice(boundary+1).map(source=>attributes.get(source.recordId))
      .findLast(value=>value?.tokenUsage)?.tokenUsage;
    const projected={...message};
    delete projected.token_usage;
    if(tokenUsage)projected.token_usage=tokenUsage;
    return projected;
  });
}

/** Pure projection: durable retries supply frozen presentation attributes. */
export function projectRecordSnapshot(appId:string,sid:string,bid:string,records:MessageRecord[],attributes:ReadonlyMap<string,MessageAnnotation|undefined>,summaries:ReadonlySet<string>,inlineSummaryIds:ReadonlySet<string>=new Set()):ProjectedMessage[] {
  const visible=records.filter(record=>(record.kind!=='summary'||summaries.has(record.recordId))&&!attributes.get(record.recordId)?.hidden);
  const recordMap=new Map(records.map(record=>[record.recordId,record]));
  return projectHistory(sid,bid,visible,inlineSummaryIds).map(item=>{
    const first=recordMap.get(item.sources[0].recordId)!;
    const blocks=item.sources.flatMap(source=>recordBlocks(recordMap.get(source.recordId)!));
    const content=first.kind!=='summary'&&item.blocks.length===1&&typeof item.blocks[0]==='string'?item.blocks[0]:JSON.stringify(blocks);
    const annotations=item.sources.map(source=>attributes.get(source.recordId));
    const feedback=annotations.every(value=>value?.feedback===annotations[0]?.feedback)?annotations[0]?.feedback??null:null;
    const tokenUsage = annotations.findLast(value => value?.tokenUsage)?.tokenUsage;
    // Compaction records belong to the work timeline but are not SDK fork
    // boundaries. Keep the complete source inventory for feedback and identity.
    const forkSource=item.sources.findLast(source=>recordMap.get(source.recordId)?.kind==='message')??null;
    return {...(tokenUsage ? {token_usage:tokenUsage} : {}),id:item.sources.length===1?first.recordId:item.id,session_id:appId,role:first.kind==='summary'?'assistant':first.message.role,content,created_at:first.createdAt,sources:item.sources,forkSource,durationMs:annotations.find(value=>value?.durationMs!==undefined)?.durationMs,feedback,sdk_message_id:first.messageId};
  });
}

type HistoryOptions = { limit?: number; cursor?: string; around?: string; includeRecoveredInputs?: boolean };

export async function readAppHistory(db:Database.Database,appId:string,options:HistoryOptions={}) {
  assertSessionStoreReady(db);
  await prepareAppSessionAccess(db, appId);
  return readAppHistorySnapshot(db, appId, options);
}

/** Synchronous read seam: callers must complete session admission first. */
export function readAppHistorySnapshot(db:Database.Database,appId:string,options:HistoryOptions={}) {
  // One read transaction binds revision, grouping, annotations and bodies to
  // the same SQLite snapshot, including writes from another app process.
  return db.transaction(()=>{
    const state=db.prepare(`SELECT s.session_id,s.current_branch_id,s.transcript_revision FROM chat_sessions c
      LEFT JOIN sdk_sessions s ON s.session_id=c.sdk_session_id AND s.app_scope_id=c.id AND s.deleted_at IS NULL
      WHERE c.id=?`).get(appId) as {session_id:string|null;current_branch_id:string|null;transcript_revision:number|null}|undefined;
    const sid=state?.session_id,bid=state?.current_branch_id;
    const revision=state?.transcript_revision;
    const {groups,timestamps,inlineSummaryIds,branchRecords}=sid && bid ? indexHistoryPage(db,sid,bid)
      : { groups: [], timestamps: new Map<string,string>(), inlineSummaryIds: new Set<string>(), branchRecords: new Map() };
    type Entry={group:(typeof groups)[number];created_at:string}|{event:Message;created_at:string};
    const {inputs, discarded, ordinal} = readRecoveredInputs(db, appId, branchRecords, options.includeRecoveredInputs);
    const runtimeEvents = readSessionEventEntries(db,appId).filter(event => !discarded.has(event.generationId));
    const events=groupRuntimeEvents(db,appId,sid ?? '',groups,timestamps,runtimeEvents,branchRecords);
    const entries:Entry[]=groups.map(group=>({group,created_at:[timestamps.get(group.sources[0].recordId)!,...(events.inline.get(group)??[]).map(event=>event.created_at)].sort()[0]}));
    const {messages: standalone, after} = historyEventOrder(inputs, runtimeEvents, events.standalone);
    for(const event of standalone) {
      const boundary = after.get(event);
      const index=entries.findIndex(entry=>entry.created_at>event.created_at ||
        (boundary !== undefined && entry.created_at===event.created_at && 'group' in entry &&
          ordinal.get(entry.group.sources[0].messageId)! > boundary));
      entries.splice(index<0?entries.length:index,0,{event,created_at:event.created_at});
    }
    // Hidden annotations and runtime events change page positions without a
    // transcript write. Bind the cursor to this visible ordered inventory too.
    const inventory=createHash('sha256').update(JSON.stringify(entries.map(entry=>'event' in entry?['event',entry.event.id]:['group',entry.group.id,events.inline.get(entry.group)?.map(event=>event.id)]))).digest('hex');
    let end=entries.length;
    if(options.cursor){
      try {
        const c=JSON.parse(Buffer.from(options.cursor,'base64url').toString()) as {sid:string;bid:string;revision:number;inventory:string;end:number};
        if(c.sid!==sid||c.bid!==bid||c.revision!==revision||c.inventory!==inventory||!Number.isSafeInteger(c.end)||c.end<0||c.end>entries.length) throw new Error();
        end=c.end;
      } catch {throw new HistoryReloadRequired('Stale or invalid history cursor; reload');}
    }
    const limit=options.limit??50;
    let start=Math.max(0,end-limit);
    if(options.around){
      const index=entries.findIndex(entry=>'event' in entry?entry.event.id===options.around
        :entry.group.id===options.around||entry.group.sources.some(source=>source.messageId===options.around||source.recordId===options.around)
          ||events.inline.get(entry.group)?.some(event=>event.id===options.around)
          ||(events.inline.has(entry.group)&&runtimeEventGroupId(entry.group.sources,events.inline.get(entry.group)!)===options.around));
      if(index<0)return null;
      start=Math.max(0,index-Math.floor(limit/2));end=Math.min(entries.length,start+limit);
    }
    const messages=entries.slice(start,end).flatMap(entry=>{
      if('event' in entry)return [entry.event];
      if(!sid||!bid)throw new Error('Missing session for SDK history group');
      const records=entry.group.sources.map(source=>({...requireRecord(db,sid,source.recordId),createdAt:timestamps.get(source.recordId)!}));
      const messages=projectAppRecords(db,appId,sid,bid,records,inlineSummaryIds);
      const failures=events.inline.get(entry.group)??[];
      if(!failures.length)return messages;
      const parts=records.map(record=>({created_at:record.createdAt,blocks:recordBlocks(record)}));
      return messages.map(message=>interleaveRuntimeEvents(message,parts,failures));
    });
    if(options.includeRecoveredInputs) attachInputReceipts(db,appId,messages);
    return {messages,hasMore:start>0,nextCursor:start?Buffer.from(JSON.stringify({sid,bid,revision,inventory,end:start})).toString('base64url'):undefined};
  })();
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
    const flush=()=>{
      if(!group.length) return;
      const records=group.map(row=>requireRecord(db,sid,row.record_id));
      // A revision (e.g. image stripping) can follow the early user checkpoint.
      // Fold only these certified versions, never pull a later generation into this proof.
      const effective=foldEffectiveHistory(records, records.map(record=>record.recordId));
      messages.push(...projectAppRecords(db,appId,sid,group[0].branch_id,effective));
      group=[];
    };
    for(const row of rows){if(group.length&&group[0].branch_id!==row.branch_id) flush();group.push(row);}flush();
    const timestamps=new Map(rows.map(row=>{
      const record=orderHistoryForDisplay([requireRecord(db,sid,row.record_id)])[0];
      return [row.record_id,record.createdAt];
    }));
    const groups=messages.filter((message):message is ProjectedMessage=>Boolean(message.sources?.length));
    const events=groupRuntimeEvents(db,appId,sid,groups,timestamps,readSessionEventEntries(db,appId,generationId));
    const projected=messages.map(message=>{
      const failures=events.inline.get(message as ProjectedMessage)??[];
      if(!failures.length)return message;
      const parts=message.sources!.map(source=>({created_at:timestamps.get(source.recordId)!,blocks:recordBlocks(requireRecord(db,sid,source.recordId))}));
      return interleaveRuntimeEvents(message,parts,failures);
    });
    for(const event of events.standalone){
      const index=projected.findIndex(message=>message.created_at>event.created_at);
      projected.splice(index<0?projected.length:index,0,event);
    }
    attachInputReceipts(db,appId,projected);
    return {status:200,body:{messages:projected,hasMore:false,proof:persisted.proof}};
  })();
}
