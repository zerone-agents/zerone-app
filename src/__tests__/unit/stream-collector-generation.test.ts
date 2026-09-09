import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { NextRequest } from 'next/server';
import { POST as stop } from '../../app/api/chat/interrupt/route';
import { acquireSessionLock, addMessage, getDb, getMessages, getSession, releaseSessionLock, setSessionRuntimeStatus, StreamGenerationStore } from '../../lib/db';
import { createRuntimeCallbacks } from '../../app/api/chat/_runtime-callbacks';
import { getStreamRegistry } from '../../lib/stream-registry';
import { collectStreamResponse } from '../../app/api/chat/_stream-collector';
import type { AgentRuntimeEvent } from '../../types';

afterEach(() => getStreamRegistry().dispose());

it('persists an error-only generation in its proved message history', async () => {
  const sessionId = crypto.randomUUID();
  getDb().prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  const store = new StreamGenerationStore(getDb());
  const { collectorStream, generation } = getStreamRegistry().register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.enqueue({ type: 'error', data: 'provider unavailable' });
      controller.close();
    },
  }), { sdkSessionId: '', lifecycle: store });
  await collectStreamResponse(collectorStream, sessionId, {}, undefined, generation);
  const messages = getMessages(sessionId).messages;
  assert.deepEqual(messages.map(({ role, content }) => ({ role, content })), [
    { role: 'error', content: 'provider unavailable' },
  ]);
  assert.deepEqual(store.readPersistedGeneration(sessionId, generation.generationId)?.messageIds, messages.map(({ id }) => id));
});

it('collector commits generation messages and proof before its completion callback', async () => {
  const db = getDb();
  const sessionId = crypto.randomUUID();
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  const store = new StreamGenerationStore(db);
  const registry = getStreamRegistry();
  const { collectorStream, generation } = registry.register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.enqueue({ type: 'text', data: 'generation answer' });
      controller.enqueue({ type: 'done', data: '' });
      controller.close();
    },
  }), { sdkSessionId: '', lifecycle: store });
  let callbackProof = false;
  await collectStreamResponse(collectorStream, sessionId, {}, () => {
    callbackProof = store.readPersistedGeneration(sessionId, generation.generationId) !== null;
  }, generation);
  const persisted = store.readPersistedGeneration(sessionId, generation.generationId);
  assert.equal(callbackProof, true);
  assert.equal(persisted?.proof.committedThroughSeq, await generation.terminalObserved);
  assert.equal(persisted?.messageIds.length, 1);
  assert.equal((db.prepare('SELECT content FROM messages WHERE id = ?').get(persisted!.messageIds[0]) as { content: string }).content, 'generation answer');
  assert.equal(store.listGenerationInventory(sessionId).inventoryRevision, 3);
});

for (const boundary of [undefined, 'assistant_complete', 'tool_results_complete', 'thinking_delta', 'stop'] as const) {
it(`collector retains ownership and history order across retries (${boundary ?? 'normal send'})`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const db = getDb();
  const sessionId = crypto.randomUUID();
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  assert.equal(acquireSessionLock(sessionId, 'a', 'test'), true);
  setSessionRuntimeStatus(sessionId, 'running');
  addMessage(sessionId, 'user', 'question A');
  const store = new StreamGenerationStore(db);
  const { collectorStream, generation } = getStreamRegistry().register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.enqueue({ type: 'text', data: 'must roll back' });
      controller.close();
    },
  }), { sdkSessionId: '', lifecycle: store });
  db.exec("CREATE TEMP TRIGGER reject_generation_link BEFORE INSERT ON stream_generation_messages BEGIN SELECT RAISE(ABORT, 'simulated proof write failure'); END");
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
    assert.deepEqual(getMessages(sessionId).messages.map(message => message.content), ['question A']);
    assert.equal(store.listGenerationInventory(sessionId).activeGeneration?.state, 'terminal-awaiting-persist');
    t.mock.timers.tick(1000);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(completions, 0);
    assert.equal(store.readPersistedGeneration(sessionId, generation.generationId), null);
  } finally {
    db.exec('DROP TRIGGER reject_generation_link');
  }
  t.mock.timers.tick(2000);
  await collecting;
  const persisted = store.readPersistedGeneration(sessionId, generation.generationId);
  assert.equal(persisted?.messageIds.length, 1);
  assert.equal(getMessages(sessionId).messages[1]?.content, 'must roll back');
  t.mock.timers.tick(60000);
  assert.equal(getMessages(sessionId).messages.length, 2);
  assert.equal(completions, 1);
  assert.equal(getSession(sessionId)?.runtime_status, 'idle');
  assert.equal(acquireSessionLock(sessionId, 'b', 'test'), true);
  addMessage(sessionId, 'user', 'question B');
  const next = getStreamRegistry().register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.enqueue({ type: 'text', data: 'answer B' });
      controller.close();
    },
  }), { sdkSessionId: '', lifecycle: store });
  await collectStreamResponse(next.collectorStream, sessionId, {}, () => { releaseSessionLock(sessionId, 'b'); }, next.generation);
  assert.deepEqual(getMessages(sessionId).messages.map(message => message.content),
    ['question A', 'must roll back', 'question B', 'answer B']);
});
}

it('ends persistence waiting without resurrecting a deleted session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const db = getDb();
  const sessionId = crypto.randomUUID();
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  const store = new StreamGenerationStore(db);
  const { collectorStream, generation } = getStreamRegistry().register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.enqueue({ type: 'text', data: 'unsaved' });
      controller.close();
    },
  }), { sdkSessionId: '', lifecycle: store });
  db.exec("CREATE TEMP TRIGGER reject_deleted_generation BEFORE INSERT ON stream_generation_messages BEGIN SELECT RAISE(ABORT, 'save unavailable'); END");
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
    db.exec('DROP TRIGGER reject_deleted_generation');
  }
});

it('persists partial assistant content followed by the original structured runtime error', async () => {
  const sessionId = crypto.randomUUID();
  getDb().prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  const store = new StreamGenerationStore(getDb());
  const error = JSON.stringify({ errorCode: 'chat.error.streamInterrupted' });
  const { collectorStream, generation } = getStreamRegistry().register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.enqueue({ type: 'text', data: 'partial answer' });
      controller.enqueue({ type: 'error', data: error });
      controller.close();
    },
  }), { sdkSessionId: '', lifecycle: store });
  await collectStreamResponse(collectorStream, sessionId, {}, undefined, generation);
  const messages = getMessages(sessionId).messages;
  assert.deepEqual(messages.map(({ role, content }) => ({ role, content })), [
    { role: 'assistant', content: 'partial answer' }, { role: 'error', content: error },
  ]);
  assert.deepEqual(store.readPersistedGeneration(sessionId, generation.generationId)?.messageIds, messages.map(({ id }) => id));
});
