import assert from 'node:assert/strict';
import { it } from 'node:test';
import { NextRequest } from 'next/server';
import { GET } from '../../app/api/chat/sessions/[id]/messages/route';
import { createSession, getDb, StreamGenerationStore } from '../../lib/db';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { appendAppMessage } from '../../lib/session-store/app-operations';
import { finalizeGeneration } from '../../lib/session-store/generation';

it('generation reconciliation reads exactly its committed messages and validates the token', async () => {
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const session = createSession('generation read');
  const store = new StreamGenerationStore(getDb());
  store.registerStreamGeneration(session.id, 'a', 1);
  store.markGenerationTerminal(session.id, 'a', 5);
  const runtime = await createAppSessionRuntime(session.id,'a');
  const sdkId=runtime.agentOptions.sessionId!;
  await runtime.run(()=>appendSessionMessage(runtime.store,runtime.coordinator,{appSessionId:session.id,sessionId:sdkId,rootSessionId:sdkId},{role:'assistant',content:'first generation'},true));
  await runtime.close();
  finalizeGeneration(getDb(),{appSessionId:session.id,generationId:'a'});
  const token=store.readPersistedGeneration(session.id,'a')!.proof.commitToken;
  await appendAppMessage(session.id,'assistant','later generation');
  const read = (query: string) => GET(new NextRequest(`http://localhost/api/chat/sessions/${session.id}/messages?${query}`),
    { params: Promise.resolve({ id: session.id }) });
  const response = await read(`generationId=a&commitToken=${token}`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.messages.map((message: { content: string }) => message.content), ['first generation']);
  assert.equal(body.proof.committedThroughSeq, 5);
  assert.equal(body.proof.generationId, 'a');
  assert.equal((await read('generationId=a&commitToken=wrong')).status, 409);
  assert.equal((await read('generationId=unknown&commitToken=token')).status, 404);
  assert.equal((await read('generationId=a')).status, 400);
  assert.equal((await read('generationId=a&commitToken=token&limit=1')).status, 400);
});
