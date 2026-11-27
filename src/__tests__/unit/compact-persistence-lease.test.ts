import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { NextRequest } from 'next/server';
import { acquireSessionLock, getDb, getSession, releaseSessionLock, setSessionRuntimeStatus, StreamGenerationStore } from '@/lib/db';
import { appendAppMessage } from '@/lib/session-store/app-operations';
import { createAppSessionRuntime } from '@/lib/session-store/runtime';
import { appendSessionMessage } from '@/lib/session-store/operations';
import { readAppHistory } from '@/lib/session-store/app-history';
import { getStreamRegistry } from '@/lib/stream-registry';
import { collectCompactStream } from '@/app/api/chat/compact/_collect-compact-stream';
import { validateChatRequestAsync } from '@/app/api/chat/_request-validator';
import { collectStreamResponse } from '@/app/api/chat/_stream-collector';
import type { AgentRuntimeEvent } from '@/types';

it('renews compact ownership beyond ten minutes of failed persistence and releases it after saving', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: Date.now() });
  const db = getDb(); const sessionId = crypto.randomUUID();
  const registry = getStreamRegistry();
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  registerNativeFixtureSessions(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const store = new StreamGenerationStore(db);
  assert.equal(acquireSessionLock(sessionId, 'compact-a', 'test', 600), true);
  setSessionRuntimeStatus(sessionId, 'compacting');
  await appendAppMessage(sessionId, 'user', 'compact A');
  const register = (event: AgentRuntimeEvent) => registry.register(sessionId, (_abort,generationId) => new ReadableStream<AgentRuntimeEvent>({
    async start(controller) {
      try {
        const runtime=await createAppSessionRuntime(sessionId,generationId);
        const sid=runtime.agentOptions.sessionId!;
        try {
          await runtime.run(()=>appendSessionMessage(runtime.store,runtime.coordinator,{appSessionId:sessionId,sessionId:sid,rootSessionId:sid},{role:'assistant',content:event.type==='compact'?'summary A':event.data},true));
        } finally {await runtime.close();}
        controller.enqueue(event);controller.close();
      } catch(error){controller.error(error);}
    },
  }), { sdkSessionId: '', lifecycle: store });
  const a = register({ type: 'compact', data: JSON.stringify({ phase: 'end', summary: 'summary A' }) });
  let unavailable=true;
  const prepare=db.prepare;
  t.mock.method(db,'prepare',function(sql:string){
    if(unavailable&&sql.startsWith('UPDATE stream_generations SET state=')&&sql.includes('commit_token=')) throw Object.assign(new Error('simulated SQLite busy'),{code:'SQLITE_BUSY'});
    return prepare.call(db,sql);
  });
  const collecting = collectCompactStream(a.collectorStream, sessionId, 'compact-a', a.generation);
  const request = () => new NextRequest('http://localhost/api/chat', {
    method: 'POST', body: JSON.stringify({ session_id: sessionId, content: 'question B' }),
    headers: { 'Content-Type': 'application/json' },
  });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    for (let minute = 0; minute < 12; minute++) {
      t.mock.timers.tick(60000);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    assert.equal(store.readPersistedGeneration(sessionId, a.generation.generationId), null);
    assert.equal(getSession(sessionId)?.runtime_status, 'compacting');
    const blocked = await validateChatRequestAsync(request());
    assert.ok('error' in blocked, 'new requests must remain blocked after the original lease expires');
    assert.equal(blocked.error.status, 409);
  } finally {
    unavailable=false;
    t.mock.timers.tick(30000);
    await collecting;
    registry.dispose();
  }
  assert.ok(store.readPersistedGeneration(sessionId, a.generation.generationId));
  assert.equal(getSession(sessionId)?.runtime_status, 'idle');
  const next = await validateChatRequestAsync(request());
  assert.ok(!('error' in next));
  await appendAppMessage(sessionId, 'user', 'question B');
  const b = register({ type: 'text', data: 'answer B' });
  await collectStreamResponse(b.collectorStream, sessionId, {}, () => {
    releaseSessionLock(sessionId, next.lockId);
  }, b.generation);
  const page=await readAppHistory(db,sessionId);
  assert.ok(page);
  const history = page.messages;
  assert.equal(history.length, 4);
  assert.equal(history[0].content, 'compact A');
  assert.match(history[1].content, /summary A/);
  assert.equal(history[2].content, 'question B');
  assert.equal(history[3].content, 'answer B');
  // Reuse the old token deliberately: a leaked renewal timer would extend it.
  assert.equal(acquireSessionLock(sessionId, 'compact-a', 'test', 600), true);
  for (let minute = 0; minute < 12; minute++) t.mock.timers.tick(60000);
  assert.equal(acquireSessionLock(sessionId, 'after-cleanup', 'test', 600), true);
  releaseSessionLock(sessionId, 'after-cleanup');
  registry.dispose();
});
