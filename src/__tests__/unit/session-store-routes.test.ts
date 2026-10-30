import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { POST, PUT, PATCH } from '../../app/api/chat/messages/route';
import { getDb, closeDb } from '../../lib/db/connection';
import type { MessageIdentity } from '../../lib/session-store/types';
import { GET as readMessages } from '../../app/api/chat/sessions/[id]/messages/route';

const request = (method:string, body:unknown) => new NextRequest('http://localhost/api/chat/messages', { method,body:JSON.stringify(body) });

test('direct message routes use SDK append/revise and annotations, never App body mirrors', async t => {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('image-session')");
  registerNativeFixtureSessions(db);
  let modelCalls = 0;
  t.mock.method(globalThis,'fetch',async()=>{ modelCalls++; throw new Error('no model needed'); });
  try {
    const created = await POST(request('POST',{ session_id:'image-session',role:'user',content:'draw a cat' }));
    assert.equal(created.status,200);
    const payload = await created.json() as { message:{ sources:MessageIdentity[] } };
    assert.ok(payload.message.sources?.length);
    assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(),0);
    const source = payload.message.sources[0];
    const revised = await PUT(request('PUT',{ session_id:'image-session',source,content:'draw a dog' }));
    assert.equal(revised.status,200);
    const revision = await revised.json() as { source:MessageIdentity };
    assert.notEqual(revision.source.recordId,source.recordId);
    const original = db.prepare('SELECT message_json FROM sdk_message_records WHERE record_id=?').pluck().get(source.recordId) as string;
    assert.match(original,/draw a cat/);
    const patch = await PATCH(request('PATCH',{ session_id:'image-session',source:revision.source,attributes:{ feedback:'positive',durationMs:250 } }));
    assert.equal(patch.status,200);
    const rejectedBatch=await PATCH(request('PATCH',{session_id:'image-session',sources:[revision.source,{...revision.source,sessionId:'foreign'}],attributes:{feedback:'negative'}}));
    assert.equal(rejectedBatch.status,400);
    assert.equal(JSON.parse(db.prepare('SELECT attributes_json FROM message_annotations WHERE record_id=?').pluck().get(revision.source.recordId) as string).feedback,'positive');
    const batch=await PATCH(request('PATCH',{session_id:'image-session',sources:[revision.source],attributes:{feedback:'negative'}}));
    assert.equal(batch.status,200);
    assert.equal(db.prepare('SELECT count(*) FROM sdk_message_records').pluck().get(),2);
    const historyResponse = await readMessages(new NextRequest('http://localhost/api/chat/sessions/image-session/messages'), {params:Promise.resolve({id:'image-session'})});
    assert.equal(historyResponse.status,200);
    const history = await historyResponse.json() as {messages:Array<{content:string;sources:MessageIdentity[]}>};
    assert.equal(history.messages.length,1);
    assert.equal(history.messages[0].content,'draw a dog');
    assert.deepEqual(history.messages[0].sources,[revision.source]);
    const stale = await PUT(request('PUT',{ session_id:'image-session',source,content:'must not overwrite newer version' }));
    assert.equal(stale.status,409);
    t.mock.timers.enable({apis:['Date'],now:Date.now()+1000});
    await POST(request('POST',{session_id:'image-session',role:'user',content:'second message'}));
    t.mock.timers.tick(1000);
    await PUT(request('PUT',{session_id:'image-session',source:revision.source,content:'revised first message'}));
    const ordered=await readMessages(new NextRequest('http://localhost/api/chat/sessions/image-session/messages'),{params:Promise.resolve({id:'image-session'})});
    assert.deepEqual((await ordered.json()).messages.map((message:{content:string})=>message.content),['revised first message','second message']);
    const page=await readMessages(new NextRequest('http://localhost/api/chat/sessions/image-session/messages?limit=1'),{params:Promise.resolve({id:'image-session'})});
    const latestPage=await page.json();
    assert.equal(latestPage.hasMore,true);
    assert.equal(latestPage.messages[0].content,'second message');
    assert.ok(latestPage.nextCursor);
    const earlierUrl=`http://localhost/api/chat/sessions/image-session/messages?limit=1&cursor=${encodeURIComponent(latestPage.nextCursor)}`;
    const earlier=await readMessages(new NextRequest(earlierUrl),{params:Promise.resolve({id:'image-session'})});
    assert.equal(earlier.status,200);
    assert.equal((await earlier.json()).messages[0].content,'revised first message');
    await POST(request('POST',{session_id:'image-session',role:'user',content:'new revision invalidates pagination'}));
    assert.equal((await readMessages(new NextRequest(earlierUrl),{params:Promise.resolve({id:'image-session'})})).status,409);
    assert.equal(modelCalls,0);
    assert.equal(db.prepare("SELECT count(*) FROM sdk_operation_journal WHERE state!='handed-off'").pluck().get(),0);
  } finally { closeDb(); }
});

test('ambiguous body writes are rejected instead of finding the latest assistant', async () => {
  assert.equal((await PUT(request('PUT',{ session_id:'s',prompt_hint:'cat',content:'new' }))).status,400);
  assert.equal((await PUT(request('PUT',{ session_id:'s',raw_request_block:'old',content:'new' }))).status,400);
  assert.equal((await PATCH(request('PATCH',{ session_id:'s',content:'new' }))).status,400);
});
