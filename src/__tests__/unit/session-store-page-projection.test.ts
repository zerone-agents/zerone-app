import assert from 'node:assert/strict';
import test from 'node:test';
import type { MessageRecord } from '@zerone-agent/agent-sdk/store';
import { getDb, closeDb, createSession } from '../../lib/db';
import { createAppOperationRuntime } from '../../lib/session-store/runtime';
import { createSQLiteSessionStore } from '../../lib/session-store/sqlite-store';
import { foldEffectiveHistory } from '../../lib/session-store/history';
import { readAppHistory, projectAppRecords } from '../../lib/session-store/app-history';
import { writeAnnotation } from '../../lib/session-store/annotations';
import { reviseAppMessage, appendAppMessage } from '../../lib/session-store/app-operations';
import { recordSessionError, readSessionEvents } from '../../lib/session-store/events';
import type { Message } from '../../types';

test('page materialization matches complete history across versions, groups, hidden records and summaries', async () => {
  const db=getDb();db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  try {
    const session=createSession('Page equivalence');
    const runtime=await createAppOperationRuntime(session.id);
    const sid=runtime.agentOptions.sessionId!,bid='main';
    const records:MessageRecord[]=Array.from({length:80},(_,index)=>({recordId:`r${index}`,messageId:`m${index}`,kind:'message',actor:{kind:'main'},createdAt:new Date(Date.UTC(2026,0,1,0,index)).toISOString(),message:{id:`m${index}`,role:index%4===0||index%4===2?'user':'assistant',content:index%4===2?[{type:'tool_result',tool_use_id:`call${index}`,content:'result'}]:`text ${index}`}}));
    try {
      await runtime.run(()=>runtime.coordinator.execute(sid,{kind:'checkpoint',expectedRevision:null,changeSet:{kind:'checkpoint',branchId:bid,newRecords:records}}));
      const state=await runtime.store.loadSession(sid);assert.ok(state);
      const summary={summaryRecordId:'summary',covers:{branchId:bid,recordIds:state.branches[0].effective}};
      await runtime.run(()=>runtime.coordinator.execute(sid,{kind:'compact',expectedRevision:state.revision,changeSet:{kind:'compact',branchId:bid,newRecords:[{recordId:'summary',message:{id:'summary-message',role:'assistant',content:'all previous records'},kind:'summary',actor:{kind:'sdk'}}],summary,context:{segments:[{kind:'summary',...summary}]}}}));
    } finally {await runtime.close();}
    // Revising a version keeps its original display position and timestamp.
    await reviseAppMessage(session.id,{sessionId:sid,branchId:bid,messageId:'m5',recordId:'r5'},'revised fifth');
    writeAnnotation(db,session.id,{sessionId:sid,branchId:bid,messageId:'m8',recordId:'r8'},{hidden:true});
    writeAnnotation(db,session.id,{sessionId:sid,branchId:bid,messageId:'m9',recordId:'r9'},{feedback:'positive'});
    recordSessionError(db,session.id,'error-run','runtime error');
    const store=createSQLiteSessionStore(db,{now:Date.now,authorization:'required',receiptRetentionMs:Infinity});
    const state=await store.loadSession(sid);assert.ok(state);
    const {records:all}=await store.loadHistory(sid,bid,{includeSuperseded:true});
    const expected:Message[]=projectAppRecords(db,session.id,sid,bid,foldEffectiveHistory(all,state.branches[0].effective));
    for(const event of readSessionEvents(db,session.id)) {
      const index=expected.findIndex(message=>message.created_at>event.created_at);
      expected.splice(index<0?expected.length:index,0,event);
    }
    const actual:Message[]=[];
    let cursor:string|undefined;
    do {
      const page=await readAppHistory(db,session.id,{limit:3,cursor});assert.ok(page);
      actual.unshift(...page.messages);cursor=page.nextCursor;
    } while(cursor);
    assert.deepEqual(actual,expected);
    for(const around of [expected[2].id,'r5','m5','summary',expected.at(-1)!.id]) {
      const index=expected.findIndex(message=>message.id===around||('sources' in message&&(message.sources as Array<{recordId:string;messageId:string}>).some(source=>source.recordId===around||source.messageId===around)));
      const page=await readAppHistory(db,session.id,{limit:3,around});
      if(index<0)assert.equal(page,null);
      else {const start=Math.max(0,index-1);assert.deepEqual(page?.messages,expected.slice(start,start+3));}
    }
    const page=await readAppHistory(db,session.id,{limit:3});assert.ok(page?.nextCursor);
    await appendAppMessage(session.id,'user','new revision');
    await assert.rejects(readAppHistory(db,session.id,{cursor:page.nextCursor}),/Stale|reload/);
  } finally {closeDb();}
});

test('history cursor refuses changed visible inventory even without transcript writes', async () => {
  const db=getDb();db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  try {
    const session=createSession('Presentation cursor');
    const messages=[];
    for(const content of ['A','B','C','D']) messages.push(await appendAppMessage(session.id,'user',content));
    const first=await readAppHistory(db,session.id,{limit:2});assert.ok(first?.nextCursor);
    assert.deepEqual(first.messages.map(message=>message.content),['C','D']);
    writeAnnotation(db,session.id,messages[0].sources[0],{hidden:true});
    await assert.rejects(readAppHistory(db,session.id,{limit:2,cursor:first.nextCursor}),/Stale|reload/);
    const hidden=await readAppHistory(db,session.id,{limit:2});assert.ok(hidden?.nextCursor);
    writeAnnotation(db,session.id,messages[0].sources[0],{hidden:false});
    await assert.rejects(readAppHistory(db,session.id,{limit:2,cursor:hidden.nextCursor}),/Stale|reload/);
    const restored=await readAppHistory(db,session.id,{limit:2});assert.ok(restored?.nextCursor);
    recordSessionError(db,session.id,'late-event','new runtime error');
    await assert.rejects(readAppHistory(db,session.id,{limit:2,cursor:restored.nextCursor}),/Stale|reload/);
  } finally {closeDb();}
});
