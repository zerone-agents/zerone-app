import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { getDb, closeDb, createSession, createProvider, updateSessionProviderId, upsertProviderModel, getSession } from '../../lib/db';
import { TelegramAdapter } from '../../lib/bridge/adapters/telegram-adapter';
import { deliver } from '../../lib/bridge/delivery-layer';
import { setSetting } from '../../lib/db/settings';
import { processMessage } from '../../lib/bridge/conversation-engine';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { readAppHistory } from '../../lib/session-store/app-history';
import { getStreamRegistry } from '../../lib/stream-registry';
import type { ChannelBinding } from '../../lib/bridge/types';

// The model and Telegram endpoint are isolated. Storage, adapter and delivery use production code.
test('bridge executes against SDK history and leaves a settled shared transcript', {timeout:30000}, async (t) => {
  const requests: unknown[] = [];
  const server = createServer(async (req,res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.setHeader('content-type','text/event-stream');
    for (const content of ['Bridge ','persisted answer']) {
      res.write(`data: ${JSON.stringify({choices:[{index:0,delta:{content},finish_reason:null}]})}\n\n`);
    }
    res.end(`data: ${JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})}\n\ndata: [DONE]\n\n`);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    const address=server.address();assert.ok(address && typeof address !== 'string');
    const db=getDb();db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    const provider=createProvider({name:'Bridge local fixture',protocol:'openai',base_url:`http://127.0.0.1:${address.port}/v1`,api_key:'fixture-only'});
    upsertProviderModel({provider_id:provider.id,model_id:'bridge-test',display_name:'Bridge test'});
    const session=createSession('Bridge shared history');updateSessionProviderId(session.id,provider.id);
    await appendAppMessage(session.id,'user','Prior App question');
    await appendAppMessage(session.id,'assistant','Prior App answer');
    const binding:ChannelBinding={id:'fixture-binding',channelType:'telegram',chatId:'fixture-chat',zeroneSessionId:session.id,sdkSessionId:'',workingDirectory:session.workspace_directory,model:'bridge-test',mode:'code',active:true,createdAt:'',updatedAt:''};
    const partials:string[]=[];
    const first=await processMessage({binding,text:'Bridge attachment question',files:[{id:'bridge-note',name:'bridge-note.txt',type:'text/plain',size:4,data:Buffer.from('note').toString('base64')}],callbacks:{onPartialText:text=>{partials.push(text);}}});
    assert.equal(first.hasError,false,first.errorMessage);
    assert.equal(first.responseText,'Bridge persisted answer');
    assert.ok(first.sdkSessionId);assert.equal(first.sdkSessionId,getSession(session.id)?.sdk_session_id);
    assert.ok(partials.some(text=>text.includes('Bridge')));
    const history=await readAppHistory(db,session.id);assert.ok(history);
    assert.equal(history.messages.filter(message=>message.role==='user').length,2);
    assert.ok(history.messages.some(message=>message.content.includes('bridge-note.txt')));
    assert.ok(history.messages.some(message=>message.content.includes('Bridge persisted answer')));
    assert.match(JSON.stringify(requests[0]),/Prior App question/);
    assert.match(JSON.stringify(requests[0]),/Prior App answer/);
    setSetting('telegram_bot_token', 'local-fixture');
    const adapter = new TelegramAdapter();
    const outbound = { address: { channelType: 'telegram' as const, chatId: 'synthetic' }, text: first.responseText };
    const options = { sessionId: session.id, dedupKey: session.id + ':turn-1' };
    let sends = 0;
    const endpoint = t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(url, 'https://api.telegram.org/botlocal-fixture/sendMessage');
      assert.equal(JSON.parse(String(init?.body)).text, first.responseText);
      sends++;
      return sends === 1
        ? Response.json({ok:false,description:'Service unavailable'}, {status:503})
        : Response.json({ok:true,result:{message_id:42}});
    });
    try {
      const delivered = await deliver(adapter, outbound, options);
      assert.equal(delivered.messageId, '42');
      assert.ok((await deliver(adapter, outbound, options)).ok);
      assert.equal(sends, 2);
      assert.deepEqual(await readAppHistory(db,session.id),history);
    } finally { endpoint.mock.restore(); }
    const second=await processMessage({binding,text:'Second bridge turn'});
    assert.equal(second.hasError,false,second.errorMessage);
    const resumed=requests.find(body=>JSON.stringify(body).includes('Second bridge turn'));
    assert.ok(resumed);assert.match(JSON.stringify(resumed),/Bridge attachment question/);
    assert.match(JSON.stringify(resumed),/Bridge persisted answer/);
    assert.equal(db.prepare('SELECT count(*) FROM messages WHERE session_id=?').pluck().get(session.id),0);
    assert.equal(db.prepare("SELECT count(*) FROM tasks WHERE session_id=? AND source='sdk'").pluck().get(session.id),0);
    assert.equal(db.prepare("SELECT count(*) FROM sdk_operation_journal WHERE app_session_id=? AND state IN ('prepared','committed')").pluck().get(session.id),0);
    assert.equal(db.prepare('SELECT count(*) FROM sdk_generation_producers WHERE app_session_id=? AND ended=0').pluck().get(session.id),0);
  } finally {
    getStreamRegistry().dispose();closeDb();server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }
});
