import assert from 'node:assert/strict';
import { it } from 'node:test';
import { NextRequest } from 'next/server';
import { acquireSessionLock, addMessage, getDb, getMessages, getSession, releaseSessionLock, setSessionRuntimeStatus, StreamGenerationStore } from '@/lib/db';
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
  const store = new StreamGenerationStore(db);
  assert.equal(acquireSessionLock(sessionId, 'compact-a', 'test', 600), true);
  setSessionRuntimeStatus(sessionId, 'compacting');
  addMessage(sessionId, 'user', 'compact A');
  const register = (event: AgentRuntimeEvent) => registry.register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) { controller.enqueue(event); controller.close(); },
  }), { sdkSessionId: '', lifecycle: store });
  const a = register({ type: 'compact', data: JSON.stringify({ phase: 'end', summary: 'summary A' }) });
  db.exec("CREATE TEMP TRIGGER reject_compact_save BEFORE UPDATE OF commit_token ON stream_generations BEGIN SELECT RAISE(ABORT, 'summary save unavailable'); END");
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
    db.exec('DROP TRIGGER reject_compact_save');
    t.mock.timers.tick(30000);
    await collecting;
    registry.dispose();
  }
  assert.ok(store.readPersistedGeneration(sessionId, a.generation.generationId));
  assert.equal(getSession(sessionId)?.runtime_status, 'idle');
  const next = await validateChatRequestAsync(request());
  assert.ok(!('error' in next));
  addMessage(sessionId, 'user', 'question B');
  const b = register({ type: 'text', data: 'answer B' });
  await collectStreamResponse(b.collectorStream, sessionId, {}, () => {
    releaseSessionLock(sessionId, next.lockId);
  }, b.generation);
  const history = getMessages(sessionId).messages;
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
