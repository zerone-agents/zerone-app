import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import { createSession,getDb,getMessages,StreamGenerationStore } from '../../lib/db';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { compactAppSession } from '../../lib/session-store/compact';
import { settleStreamGeneration } from '../../lib/session-store/stream-settlement';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';

for(const failCommit of [false,true]) test(`manual compact reports success only after SDK commit (failCommit=${failCommit})`,async t=>{
  const db=getDb();db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session=createSession('manual compact');
  for(let i=0;i<4;i++){
    await appendAppMessage(session.id,'user',`question ${i}`);
    await appendAppMessage(session.id,'assistant',`answer ${i}`);
  }
  t.mock.method(globalThis,'fetch',async()=>new Response('data: '+JSON.stringify({choices:[{index:0,delta:{content:'manual summary'},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}}));
  const lifecycle=new StreamGenerationStore(db);
  lifecycle.registerStreamGeneration(session.id,'compact-test',Date.now());
  const generator=compactAppSession(session.id,'compact-test',{
    cwd:os.homedir(),apiType:'openai-completions',apiKey:'test',baseURL:'https://test.invalid/v1',model:'test',settingSources:[],
  },{protectedQueries:0,toolProtectedQueries:0});
  if(failCommit){
    db.exec("CREATE TEMP TRIGGER reject_manual_summary BEFORE INSERT ON sdk_message_records WHEN NEW.kind='summary' BEGIN SELECT RAISE(ABORT,'summary commit unavailable'); END");
    let sawEnd=false;
    try {
      await assert.rejects(async()=>{for(;;){const next=await generator.next();if(next.done) break;if(next.value.phase==='end') sawEnd=true;}},/summary commit unavailable|unknown/i);
      assert.equal(sawEnd,true,'provider completion is not a commit proof');
      assert.equal(lifecycle.readPersistedGeneration(session.id,'compact-test'),null);
      assert.deepEqual(getMessages(session.id).messages,[]);
    } finally {db.exec('DROP TRIGGER reject_manual_summary');}
    return;
  }
  let result;
  for(;;){const next=await generator.next();if(next.done){result=next.value;break;}}
  assert.equal(result.compacted,true);
  assert.equal(result.summary,'manual summary');
  lifecycle.markGenerationTerminal(session.id,'compact-test',1);
  await settleStreamGeneration(session.id,{generationId:'compact-test',terminalObserved:Promise.resolve(1)});
  assert.ok(lifecycle.readPersistedGeneration(session.id,'compact-test'));
  assert.ok(Number(db.prepare("SELECT count(*) FROM sdk_message_records WHERE kind='summary'").pluck().get())>0);
  assert.deepEqual(getMessages(session.id).messages,[]);
});

test('cancelled compact keeps ownership until provider exits and never reports success',async t=>{
  const db=getDb();db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session=createSession('cancel compact');
  for(let i=0;i<4;i++) await appendAppMessage(session.id,i%2?'assistant':'user',`original ${i}`);
  const count=db.prepare('SELECT count(*) FROM sdk_message_records').pluck().get();
  let enter!:()=>void;let release!:()=>void;
  const entered=new Promise<void>(resolve=>{enter=resolve;});
  const gate=new Promise<void>(resolve=>{release=resolve;});
  t.mock.method(globalThis,'fetch',async()=>{
    enter();await gate;
    return new Response('data: '+JSON.stringify({choices:[{index:0,delta:{content:'late summary'},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  });
  const abortController=new AbortController();
  const generator=compactAppSession(session.id,'cancel-compact',{
    cwd:os.homedir(),apiType:'openai-completions',apiKey:'test',baseURL:'https://test.invalid/v1',model:'test',settingSources:[],abortController,
  },{protectedQueries:0,toolProtectedQueries:0});
  const outcome=(async()=>{for(;;){const next=await generator.next();if(next.done) return next.value;}})().then(value=>({value}),error=>({error}));
  await entered;
  abortController.abort();
  try {await assert.rejects(createAppSessionRuntime(session.id,'competing'),/lease|busy/i);}
  finally {release();}
  const result=await outcome;
  assert.ok('error' in result,'cancel must not turn into compacted success');
  assert.equal(result.error.name,'AbortError');
  assert.equal(db.prepare('SELECT count(*) FROM sdk_message_records').pluck().get(),count);
  const next=await createAppSessionRuntime(session.id,'after-cancel');
  await next.close();
});
