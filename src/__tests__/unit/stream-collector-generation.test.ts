import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { getDb, StreamGenerationStore } from '../../lib/db';
import { getStreamRegistry } from '../../lib/stream-registry';
import { collectStreamResponse } from '../../app/api/chat/_stream-collector';
import type { AgentRuntimeEvent } from '../../types';

afterEach(() => getStreamRegistry().dispose());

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

it('collector failure cannot publish a proof or leave a partial assistant message', async () => {
  const db = getDb();
  const sessionId = crypto.randomUUID();
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  const store = new StreamGenerationStore(db);
  const { collectorStream, generation } = getStreamRegistry().register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.enqueue({ type: 'text', data: 'must roll back' });
      controller.close();
    },
  }), { sdkSessionId: '', lifecycle: store });
  db.exec("CREATE TEMP TRIGGER reject_generation_link BEFORE INSERT ON stream_generation_messages BEGIN SELECT RAISE(ABORT, 'simulated proof write failure'); END");
  try {
    await collectStreamResponse(collectorStream, sessionId, {}, undefined, generation);
    assert.equal(store.readPersistedGeneration(sessionId, generation.generationId), null);
    assert.equal((db.prepare('SELECT count(*) AS n FROM messages WHERE session_id = ?').get(sessionId) as { n: number }).n, 0);
    assert.equal(store.listGenerationInventory(sessionId).activeGeneration?.state, 'terminal-awaiting-persist');
  } finally {
    db.exec('DROP TRIGGER reject_generation_link');
  }
});
