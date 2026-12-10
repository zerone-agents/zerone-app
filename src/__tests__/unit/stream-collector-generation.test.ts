import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { NextRequest } from 'next/server';
import { POST as stop } from '../../app/api/chat/interrupt/route';
import { acquireSessionLock, getDb, getMessages, getSession, releaseSessionLock, setSessionRuntimeStatus, StreamGenerationStore } from '../../lib/db';
import { createRuntimeCallbacks } from '../../app/api/chat/_runtime-callbacks';
import { getStreamRegistry } from '../../lib/stream-registry';
import { collectStreamResponse } from '../../app/api/chat/_stream-collector';
import type { AgentRuntimeEvent } from '../../types';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { readGenerationMessages } from '../../lib/session-store/app-history';
import { readAppHistory } from '../../lib/session-store/app-history';
import { appendAppMessage } from '../../lib/session-store/app-operations';

function sdkGeneration(sessionId:string,store:StreamGenerationStore,content?:string,error?:string){
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  return getStreamRegistry().register(sessionId,(_abort,generationId)=>new ReadableStream<AgentRuntimeEvent>({
    async start(controller){
      try {
        const runtime=await createAppSessionRuntime(sessionId,generationId);
        const sid=runtime.agentOptions.sessionId!;
        try {
          if(content) await runtime.run(()=>appendSessionMessage(runtime.store,runtime.coordinator,{appSessionId:sessionId,sessionId:sid,rootSessionId:sid},{role:'assistant',content},true));
        } finally {await runtime.close();}
        if(content) controller.enqueue({type:'text',data:content});
        if(error) controller.enqueue({type:'error',data:error});
        controller.close();
      } catch(cause){controller.error(cause);}
    },
  }),{sdkSessionId:'',lifecycle:store});
}

function provedMessages(sessionId:string,generationId:string,store:StreamGenerationStore){
  const persisted=store.readPersistedGeneration(sessionId,generationId);
  assert.ok(persisted);
  const result=readGenerationMessages(getDb(),sessionId,generationId,persisted.proof.commitToken);
  assert.equal(result.status,200);
  assert.ok(result.body.messages);
  return result.body.messages;
}

afterEach(() => getStreamRegistry().dispose());

async function historyMessages(sessionId:string){
  const history=await readAppHistory(getDb(),sessionId);
  assert.ok(history);
  return history.messages;
}

it('persists an error-only generation in its proved message history', async () => {
  const sessionId = crypto.randomUUID();
  getDb().prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  registerNativeFixtureSessions(getDb());
  const store = new StreamGenerationStore(getDb());
  const { collectorStream, generation } = sdkGeneration(sessionId,store,undefined,'provider unavailable');
  await collectStreamResponse(collectorStream, sessionId, {}, undefined, generation);
  const messages = provedMessages(sessionId,generation.generationId,store);
  assert.deepEqual(messages.map(({ role, content }) => ({ role, content })), [
    { role: 'error', content: 'provider unavailable' },
  ]);
  assert.deepEqual(getMessages(sessionId).messages,[]);
});

it('collector commits generation messages and proof before its completion callback', async () => {
  const db = getDb();
  const sessionId = crypto.randomUUID();
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  registerNativeFixtureSessions(db);
  const store = new StreamGenerationStore(db);
  const { collectorStream, generation } = sdkGeneration(sessionId,store,'generation answer');
  let callbackProof = false;
  await collectStreamResponse(collectorStream, sessionId, {}, () => {
    callbackProof = store.readPersistedGeneration(sessionId, generation.generationId) !== null;
  }, generation);
  const persisted = store.readPersistedGeneration(sessionId, generation.generationId);
  assert.equal(callbackProof, true);
  assert.equal(persisted?.proof.committedThroughSeq, await generation.terminalObserved);
  assert.deepEqual(provedMessages(sessionId,generation.generationId,store).map(message=>message.content),['generation answer']);
  assert.deepEqual(getMessages(sessionId).messages,[]);
  assert.equal(store.listGenerationInventory(sessionId).inventoryRevision, 3);
});

for (const boundary of [undefined, 'assistant_complete', 'tool_results_complete', 'thinking_delta', 'stop'] as const) {
it(`collector retains ownership and history order across retries (${boundary ?? 'normal send'})`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const db = getDb();
  const sessionId = crypto.randomUUID();
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  registerNativeFixtureSessions(db);
  assert.equal(acquireSessionLock(sessionId, 'a', 'test'), true);
  setSessionRuntimeStatus(sessionId, 'running');
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  await appendAppMessage(sessionId, 'user', 'question A');
  const store = new StreamGenerationStore(db);
  const { collectorStream, generation } = sdkGeneration(sessionId,store,'must roll back');
  let unavailable=true;
  const prepare=db.prepare;
  t.mock.method(db,'prepare',function(sql:string){
    if(unavailable&&sql.startsWith('INSERT INTO sdk_generation_records')) throw Object.assign(new Error('simulated SQLite busy'),{code:'SQLITE_BUSY'});
    return prepare.call(db,sql);
  });
  let completions = 0;
  if (boundary && boundary !== 'stop') {
    const callbacks = createRuntimeCallbacks(sessionId);
    assert.equal(callbacks.onSafeBoundary(boundary), false);
    setSessionRuntimeStatus(sessionId, 'steering');
    assert.equal(callbacks.onSafeBoundary(boundary), true);
    callbacks.onRuntimeStatusChange('running');
  }
  const collecting = collectStreamResponse(collectorStream, sessionId, {}, () => {
    completions++;
    releaseSessionLock(sessionId, 'a');
    setSessionRuntimeStatus(sessionId, 'idle');
  }, generation);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    if (boundary === 'stop') {
      const response = await stop(new NextRequest('http://localhost/api/chat/interrupt', {
        method: 'POST', body: JSON.stringify({ sessionId }), headers: { 'Content-Type': 'application/json' },
      }));
      assert.equal(response.status, 200);
    }
    assert.equal(completions, 0, 'failed persistence must retain collector ownership');
    assert.equal(acquireSessionLock(sessionId, 'b', 'test'), false, 'B cannot append before A is saved');
    if (boundary) assert.equal(getSession(sessionId)?.runtime_status, boundary === 'stop' ? 'running' : 'steering');
    assert.equal(store.readPersistedGeneration(sessionId, generation.generationId), null);
    assert.deepEqual(getMessages(sessionId).messages, []);
    assert.deepEqual((await historyMessages(sessionId)).map(message=>message.content),['question A','must roll back']);
    assert.equal(store.listGenerationInventory(sessionId).activeGeneration?.state, 'terminal-awaiting-persist');
    t.mock.timers.tick(1000);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(completions, 0);
    assert.equal(store.readPersistedGeneration(sessionId, generation.generationId), null);
  } finally {
    unavailable=false;
  }
  t.mock.timers.tick(2000);
  await collecting;
  assert.deepEqual(provedMessages(sessionId,generation.generationId,store).map(message=>message.content),['must roll back']);
  t.mock.timers.tick(60000);
  assert.equal((await historyMessages(sessionId)).length, 2);
  assert.equal(completions, 1);
  assert.equal(getSession(sessionId)?.runtime_status, 'idle');
  assert.equal(acquireSessionLock(sessionId, 'b', 'test'), true);
  await appendAppMessage(sessionId, 'user', 'question B');
  const next = sdkGeneration(sessionId,store,'answer B');
  await collectStreamResponse(next.collectorStream, sessionId, {}, () => { releaseSessionLock(sessionId, 'b'); }, next.generation);
  assert.deepEqual((await historyMessages(sessionId)).map(message => message.content),
    ['question A', 'must roll back', 'question B', 'answer B']);
});
}

it('ends persistence waiting without resurrecting a deleted session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const db = getDb();
  const sessionId = crypto.randomUUID();
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  registerNativeFixtureSessions(db);
  const store = new StreamGenerationStore(db);
  const { collectorStream, generation } = sdkGeneration(sessionId,store,'unsaved');
  const prepare=db.prepare;
  const injected=t.mock.method(db,'prepare',function(sql:string){
    if(sql.startsWith('INSERT INTO sdk_generation_records')) throw Object.assign(new Error('simulated SQLite busy'),{code:'SQLITE_BUSY'});
    return prepare.call(db,sql);
  });
  let completed = false;
  const collecting = collectStreamResponse(collectorStream, sessionId, {}, () => { completed = true; }, generation);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(completed, false);
    db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(sessionId);
    t.mock.timers.tick(1000);
    await collecting;
    assert.equal(completed, true);
    assert.deepEqual(getMessages(sessionId).messages, []);
  } finally {
    injected.mock.restore();
  }
});

it('persists partial assistant content followed by the original structured runtime error', async () => {
  const sessionId = crypto.randomUUID();
  getDb().prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  registerNativeFixtureSessions(getDb());
  const store = new StreamGenerationStore(getDb());
  const error = JSON.stringify({ errorCode: 'chat.error.streamInterrupted' });
  const { collectorStream, generation } = sdkGeneration(sessionId,store,'partial answer',error);
  await collectStreamResponse(collectorStream, sessionId, {}, undefined, generation);
  const messages = provedMessages(sessionId,generation.generationId,store);
  assert.deepEqual(messages.map(({ role, content }) => ({ role, content })), [
    { role: 'assistant', content: 'partial answer' }, { role: 'error', content: error },
  ]);
  assert.deepEqual(getMessages(sessionId).messages,[]);
});

it('retains every compact failure at its occurrence time across settlement retries', async t => {
  const occurredAt = Date.parse('2026-12-10T00:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: occurredAt });
  const db = getDb();
  const sessionId = crypto.randomUUID();
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  registerNativeFixtureSessions(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const store = new StreamGenerationStore(db);
  let controller!: ReadableStreamDefaultController<AgentRuntimeEvent>;
  const { collectorStream, generation } = getStreamRegistry().register(sessionId, (_abort, generationId) =>
    new ReadableStream<AgentRuntimeEvent>({
      async start(streamController) {
        const runtime = await createAppSessionRuntime(sessionId, generationId);
        try {
          const sid = runtime.agentOptions.sessionId!;
          await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator,
            { appSessionId: sessionId, sessionId: sid, rootSessionId: sid },
            { role: 'assistant', content: 'Working' }, true));
        } finally { await runtime.close(); }
        controller = streamController;
      },
    }), { sdkSessionId: '', lifecycle: store });
  while (!controller) await new Promise<void>(resolve => setImmediate(resolve));
  let unavailable = true;
  const prepare = db.prepare;
  t.mock.method(db, 'prepare', function(sql: string) {
    if (unavailable && sql.startsWith('INSERT INTO sdk_generation_records')) {
      throw Object.assign(new Error('simulated SQLite busy'), { code: 'SQLITE_BUSY' });
    }
    return prepare.call(db, sql);
  });
  const collecting = collectStreamResponse(collectorStream, sessionId, {}, undefined, generation);
  const emit = async (data: object) => {
    controller.enqueue({ type: 'compact', data: JSON.stringify(data) });
    await new Promise<void>(resolve => setImmediate(resolve));
  };
  await emit({ phase: 'start' });
  await emit({ phase: 'failed', error: 'first failure' });
  t.mock.timers.tick(1000);
  await emit({ phase: 'start' });
  await emit({ phase: 'failed', error: 'second failure' });
  // Finalization and its retry happen after the compact attempts themselves.
  t.mock.timers.tick(1000);
  controller.close();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(store.readPersistedGeneration(sessionId, generation.generationId), null);
  unavailable = false;
  t.mock.timers.tick(1000);
  await collecting;
  const events = db.prepare(`SELECT id, content, created_at FROM session_runtime_events
    WHERE app_session_id=? AND kind='compact-failed' ORDER BY created_at,id`).all(sessionId) as
    { id: string; content: string; created_at: string }[];
  assert.equal(events.length, 2, 'settlement must retain both attempts, without retry duplicates');
  assert.equal(new Set(events.map(event => event.id)).size, 2);
  assert.deepEqual(events.map(event => JSON.parse(event.content)[0].error), ['first failure', 'second failure']);
  assert.deepEqual(events.map(event => event.created_at), [
    new Date(occurredAt).toISOString(), new Date(occurredAt + 1000).toISOString(),
  ]);
  assert.ok(store.readPersistedGeneration(sessionId, generation.generationId));
});
