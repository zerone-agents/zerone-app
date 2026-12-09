import assert from 'node:assert/strict';
import { formatChatError } from '../../lib/chat-error-display';
import test from 'node:test';
import type { Agent } from '@zerone-agent/agent-sdk';
import { collectStreamResponse } from '../../app/api/chat/_stream-collector';
import { getDb, StreamGenerationStore, acquireSessionLock, releaseSessionLock } from '../../lib/db';
import { registerConversation, unregisterConversation, getConversation } from '../../lib/conversation-registry';
import { getPendingCollect } from '../../lib/pending-collects';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { readAppHistory } from '../../lib/session-store/app-history';
import { getStreamRegistry } from '../../lib/stream-registry';
import { classifyPersistenceError, serializeClassifiedError } from '../../lib/error-classifier';
import type { AgentRuntimeEvent } from '../../types';
import { registerNativeFixtureSessions } from './native-session-fixture';

test('collector releases admission after a fenced close and the next generation persists in the same session', { timeout: 10_000 }, async (t) => {
  const sessionId = crypto.randomUUID();
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  registerNativeFixtureSessions(db);
  const registry = getStreamRegistry();
  const lifecycle = new StreamGenerationStore(db);
  t.after(() => registry.dispose());
  const persistenceLogs: string[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => { persistenceLogs.push(args.map(String).join(' ')); });

  let sdkId: string | undefined;
  for (const phase of ['saved', 'interrupted', 'continued']) {
    const lockId = crypto.randomUUID();
    assert.equal(acquireSessionLock(sessionId, lockId, 'collector-recovery'), true,
      'The prior collector must release the route admission lock');
    let completed = 0;
    let sourceFailure: unknown;
    const { collectorStream, generation } = registry.register(sessionId, (_abort, generationId) => new ReadableStream<AgentRuntimeEvent>({
      async start(controller) {
        try {
          const runtime = await createAppSessionRuntime(sessionId, generationId);
          if (sdkId) assert.equal(runtime.agentOptions.sessionId, sdkId);
          sdkId = runtime.agentOptions.sessionId;
          let pendingWriteFailure: unknown;
          // Model the SDK close contract: it rethrows a failed pending write.
          // The write, fencing, runtime shutdown, stream and collector below are real.
          const agent = { close: async () => { if (pendingWriteFailure) throw pendingWriteFailure; } } as unknown as Agent;
          runtime.attach(agent);
          registerConversation(sessionId, agent, runtime.close, () => runtime.isStopped);
          const content = phase === 'saved' ? 'Previously committed answer.'
            : phase === 'continued' ? 'Continued answer.' : 'Uncommitted partial answer.';
          if (phase === 'interrupted') {
            db.prepare('UPDATE sdk_root_leases SET expires_at_ms=0 WHERE root_session_id=?').run(sdkId);
          }
          try {
            await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator,
              { appSessionId: sessionId, sessionId: sdkId!, rootSessionId: sdkId! },
              { role: 'assistant', content }, true));
          } catch (error) {
            pendingWriteFailure = error;
          }
          controller.enqueue({ type: 'text', data: content });
          if (phase === 'interrupted') {
            assert.match(String(pendingWriteFailure), /fencing: lease expired or identity mismatch/);
            await assert.rejects(unregisterConversation(sessionId), error => error === pendingWriteFailure);
            assert.equal(runtime.isStopped, true);
            controller.enqueue({ type: 'error', data: serializeClassifiedError(classifyPersistenceError(pendingWriteFailure)) });
          } else {
            assert.equal(pendingWriteFailure, undefined);
            await unregisterConversation(sessionId);
            controller.enqueue({ type: 'result', data: JSON.stringify({ subtype: 'success', is_error: false }) });
          }
          controller.enqueue({ type: 'done', data: '' });
          controller.close();
        } catch (error) {
          sourceFailure = error;
          controller.error(error);
        }
      },
    }), { sdkSessionId: sdkId ?? '', lifecycle });

    await collectStreamResponse(collectorStream, sessionId, {}, () => {
      completed++;
      assert.equal(releaseSessionLock(sessionId, lockId), true);
    }, generation);
    assert.equal(sourceFailure, undefined);
    assert.equal(completed, 1);
    assert.equal(getPendingCollect(sessionId), undefined);
    assert.equal(getConversation(sessionId), undefined);
    assert.equal(registry.getActiveSessionIds().includes(sessionId), false);

    const snapshot = registry.getSnapshot(sessionId, generation.generationId);
    assert.equal(snapshot?.phase, phase === 'interrupted' ? 'error' : 'completed');
    if (phase === 'interrupted') {
      assert.match(formatChatError(snapshot.error ?? ''), /could not be fully saved/i);
      assert.equal(lifecycle.readPersistedGeneration(sessionId, generation.generationId), null,
        'A failed checkpoint must not manufacture a persisted-generation proof');
      const history = await readAppHistory(db, sessionId);
      assert.ok(history?.messages.some(message => message.role === 'error'
        && JSON.parse(message.content).errorCode === 'chat.error.persistenceFailed'));
      assert.match(history!.messages.map(message => message.content).join('\n'), /Previously committed answer/);
      assert.doesNotMatch(history!.messages.map(message => message.content).join('\n'), /Uncommitted partial answer/);
    } else {
      assert.ok(lifecycle.readPersistedGeneration(sessionId, generation.generationId));
    }
  }
  const finalHistory = await readAppHistory(db, sessionId);
  const contents = finalHistory!.messages.map(message => message.content).join('\n');
  assert.match(contents, /Previously committed answer/);
  assert.match(contents, /Continued answer/);
  assert.equal(finalHistory!.messages.filter(message => message.role === 'error').length, 1);
  assert.equal(persistenceLogs.filter(line => line.includes('generation not sealed')).length, 1);
});
