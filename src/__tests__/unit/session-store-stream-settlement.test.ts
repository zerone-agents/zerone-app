import assert from 'node:assert/strict';
import test from 'node:test';
import { closeDb,createSession,getDb,StreamGenerationStore,getMessages } from '../../lib/db';
import { rollbackAppMessage } from '../../lib/session-store/app-operations';
import { readAppHistory } from '../../lib/session-store/app-history';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { settleStreamGeneration } from '../../lib/session-store/stream-settlement';
import { readGenerationMessages } from '../../lib/session-store/app-history';
import { collectStreamResponse } from '../../app/api/chat/_stream-collector';
import { getStreamRegistry } from '../../lib/stream-registry';
import type { AgentRuntimeEvent } from '../../types';
import { recordSessionError } from '../../lib/session-store/events';

test('undo removes only errors belonging to discarded turns, including after retry and reopen', async t => {
  t.after(closeDb);
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const { id } = createSession('Failed requests');
  async function fail(content: string) {
    const generationId = crypto.randomUUID();
    const lifecycle = new StreamGenerationStore(getDb());
    lifecycle.registerStreamGeneration(id, generationId, Date.now());
    const runtime = await createAppSessionRuntime(id, generationId);
    const sid = runtime.agentOptions.sessionId!;
    try {
      await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator,
        { appSessionId: id, sessionId: sid, rootSessionId: sid }, { role: 'user', content }, true));
    } finally { await runtime.close(); }
    lifecycle.markGenerationTerminal(id, generationId, 1);
    await settleStreamGeneration(id, { generationId, terminalObserved: Promise.resolve(1) }, '422');
  }
  const history = async () => (await readAppHistory(getDb(), id))!.messages;
  await fail('first');
  const retained = await history();
  assert.deepEqual(retained.map(m => m.content), ['first', '422']);
  for (let i = 0; i < 2; i++) {
    await fail('retry');
    const before = await history();
    assert.deepEqual(before.map(m => m.content), ['first', '422', 'retry', '422']);
    await rollbackAppMessage(id, before[2].sources![0]);
    closeDb();
    assert.deepEqual((await history()).map(m => m.id), retained.map(m => m.id));
  }
  const orphan = recordSessionError(getDb(), id, 'unrelated', 'unbound failure');
  await rollbackAppMessage(id, (await history())[0].sources![0]);
  assert.deepEqual(await history(), [orphan]);
});

test('stream terminal alone cannot prove persistence; SDK receipts hand off without body mirrors',async()=>{
  const db=getDb();db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session=createSession('SDK settlement');
  const lifecycle=new StreamGenerationStore(db);
  const generation={generationId:crypto.randomUUID(),terminalObserved:Promise.resolve(3)};
  lifecycle.registerStreamGeneration(session.id,generation.generationId,Date.now());
  lifecycle.markGenerationTerminal(session.id,generation.generationId,3);
  await assert.rejects(settleStreamGeneration(session.id,generation),/not sealed/);
  assert.equal(lifecycle.readPersistedGeneration(session.id,generation.generationId),null);
  const runtime=await createAppSessionRuntime(session.id,generation.generationId);
  const sid=runtime.agentOptions.sessionId!;
  await runtime.run(()=>appendSessionMessage(runtime.store,runtime.coordinator,{appSessionId:session.id,sessionId:sid,rootSessionId:sid},{role:'assistant',content:'SDK answer'},true));
  await assert.rejects(settleStreamGeneration(session.id,generation),/active producer/);
  await runtime.close();
  recordSessionError(db,session.id,'different-generation','must not leak');
  await settleStreamGeneration(session.id,generation,'original runtime error');
  const proof=lifecycle.readPersistedGeneration(session.id,generation.generationId)!.proof;
  const result=readGenerationMessages(db,session.id,generation.generationId,proof.commitToken);
  assert.equal(result.status,200);
  assert.ok(result.body.messages);
  assert.deepEqual(result.body.messages.map(message=>message.content),['SDK answer','original runtime error']);
  assert.deepEqual(getMessages(session.id).messages,[]);
});

test('collector hands off SDK records, not its independently accumulated preview',async()=>{
  const db=getDb();db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session=createSession('collector SDK authority');
  const lifecycle=new StreamGenerationStore(db);
  const registry=getStreamRegistry();
  const {collectorStream,generation}=registry.register(session.id,(_abort,generationId)=>new ReadableStream<AgentRuntimeEvent>({
    async start(controller){
      try {
        const runtime=await createAppSessionRuntime(session.id,generationId);
        const sid=runtime.agentOptions.sessionId!;
        try {
          await runtime.run(()=>appendSessionMessage(runtime.store,runtime.coordinator,{appSessionId:session.id,sessionId:sid,rootSessionId:sid},{role:'assistant',content:'authoritative SDK body'},true));
        } finally {await runtime.close();}
        controller.enqueue({type:'text',data:'preview must not become stored body'});
        controller.enqueue({type:'done',data:''});controller.close();
      } catch(error){controller.error(error);}
    },
  }),{sdkSessionId:'',lifecycle});
  try {
    let committedAtCallback=false;
    await collectStreamResponse(collectorStream,session.id,{},()=>{committedAtCallback=!!lifecycle.readPersistedGeneration(session.id,generation.generationId);},generation);
    assert.equal(committedAtCallback,true);
    const proof=lifecycle.readPersistedGeneration(session.id,generation.generationId)!.proof;
    const result=readGenerationMessages(db,session.id,generation.generationId,proof.commitToken);
    assert.ok(result.body.messages);
    assert.deepEqual(result.body.messages.map(message=>message.content),['authoritative SDK body']);
    assert.deepEqual(getMessages(session.id).messages,[]);
  } finally {registry.dispose();}
});
