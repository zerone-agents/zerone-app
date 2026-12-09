import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { isSdkResultError } from '../../lib/error-classifier';
import { formatChatError } from '../../lib/chat-error-display';
import { handleRuntimeEvent, type RuntimeEventCallbacks } from '../../hooks/runtime-event-handlers';
import { getStreamRegistry } from '../../lib/stream-registry';
import { collectStreamResponse } from '../../app/api/chat/_stream-collector';
import { getDb, StreamGenerationStore } from '../../lib/db';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { readAppHistory } from '../../lib/session-store/app-history';
import { registerNativeFixtureSessions } from './native-session-fixture';
import { resultHandler, type StreamContext } from '../../lib/agent-client/stream-handlers';
import type { AgentRuntimeEvent } from '../../types';

const truncatedResult = { subtype: 'success', is_error: false, truncated: true };
const resultEvent: AgentRuntimeEvent = { type: 'result', data: JSON.stringify(truncatedResult) };

afterEach(() => getStreamRegistry().dispose());

it('treats a truncated SDK success as an incomplete response', () => {
  assert.equal(isSdkResultError(truncatedResult), true);
  assert.equal(isSdkResultError({ ...truncatedResult, truncated: false }), false);
});

it('forwards the truncated result and emits an interruption notification instead of success', () => {
  const events: AgentRuntimeEvent[] = [];
  const context: StreamContext = {
    enqueue: event => events.push(event),
    sessionId: 'truncated-result-notification',
    agentRef: { current: null },
    agentOptions: {},
    providerId: 'test',
    telegramOpts: {},
  };
  resultHandler({ type: 'result', ...truncatedResult }, context);
  assert.deepEqual(events.map(event => event.type), ['result', 'status']);
  assert.equal(JSON.parse(events[0].data).truncated, true);
  const notification = JSON.parse(events[1].data);
  assert.equal(notification.notification, true);
  assert.match(notification.message, /interrupted/i);
  assert.notEqual(notification.message, 'success');
});

it('reports interruption in the renderer without discarding the received partial answer', () => {
  let error = '';
  let completed = false;
  const callbacks = {
    onStatus: () => {},
    onError: (value: string) => { error = value; },
    onResult: () => { completed = true; },
  } as unknown as RuntimeEventCallbacks;
  const content = handleRuntimeEvent(resultEvent, 'Partial answer', new Map(), callbacks);
  assert.equal(completed, false);
  assert.equal(content, 'Partial answer');
  assert.equal(JSON.parse(error).errorCode, 'chat.error.responseInterrupted');
  assert.match(formatChatError(error), /interrupted/i);
  assert.doesNotMatch(formatChatError(error), /Conversation error: success/);
});

it('forwards later structured runtime errors separately from the partial answer', () => {
  let error = '';
  const callbacks = {
    onError: (value: string) => { error = value; },
  } as unknown as RuntimeEventCallbacks;
  const payload = JSON.stringify({ category: 'persistence', rawMessage: 'Final checkpoint failed', details: 'Pending writes retained' });
  const content = handleRuntimeEvent({ type: 'error', data: payload }, 'Partial answer', new Map(), callbacks);
  assert.equal(content, 'Partial answer');
  assert.equal(error, payload);
});

it('replaces an earlier interruption code when persistence subsequently fails', async () => {
  const sessionId = crypto.randomUUID();
  const { collectorStream, generation } = getStreamRegistry().register(sessionId, () => new ReadableStream<AgentRuntimeEvent>({
    start(controller) {
      controller.enqueue({ type: 'text', data: 'Partial answer' });
      controller.enqueue(resultEvent);
      controller.enqueue({ type: 'error', data: JSON.stringify({
        category: 'persistence',
        rawMessage: 'WriteNotAuthorizedError: fencing: lease expired or identity mismatch',
      }) });
      controller.close();
    },
  }), { sdkSessionId: '' });
  const reader = collectorStream.getReader();
  try {
    while (!(await reader.read()).done) { /* Drain the collector branch. */ }
  } finally {
    reader.releaseLock();
  }
  await generation.terminalObserved;

  const snapshot = getStreamRegistry().getSnapshot(sessionId, generation.generationId);
  assert.equal(snapshot?.phase, 'error');
  assert.equal(snapshot.errorCode, null, 'the later error must not use the interrupted-response translation');
  assert.equal(snapshot.errorParams, null);
  assert.match(formatChatError(snapshot.error ?? ''), /saved|save/i);
  assert.match(snapshot.error ?? '', /lease expired/);
  assert.match(snapshot.streamingContent, /Partial answer/);
});

it('persists the interrupted status alongside committed partial content and exposes a failed live snapshot', async () => {
  const sessionId = crypto.randomUUID();
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
  registerNativeFixtureSessions(db);
  const lifecycle = new StreamGenerationStore(db);
  const { collectorStream, generation } = getStreamRegistry().register(sessionId, (_abort, generationId) => new ReadableStream<AgentRuntimeEvent>({
    async start(controller) {
      try {
        const runtime = await createAppSessionRuntime(sessionId, generationId);
        const sid = runtime.agentOptions.sessionId!;
        try {
          await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator,
            { appSessionId: sessionId, sessionId: sid, rootSessionId: sid },
            { role: 'assistant', content: 'Partial answer' }, true));
        } finally {
          await runtime.close();
        }
        controller.enqueue({ type: 'text', data: 'Partial answer' });
        controller.enqueue(resultEvent);
        controller.enqueue({ type: 'done', data: '' });
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  }), { sdkSessionId: '', lifecycle });

  await collectStreamResponse(collectorStream, sessionId, {}, undefined, generation);

  const snapshot = getStreamRegistry().getSnapshot(sessionId, generation.generationId);
  assert.equal(snapshot?.phase, 'error');
  assert.equal(snapshot.errorCode, 'chat.error.responseInterrupted');
  assert.equal(JSON.parse(snapshot.error!).errorCode, 'chat.error.responseInterrupted');
  assert.match(formatChatError(snapshot.error ?? ''), /interrupted/i);
  assert.match(snapshot.streamingContent, /Partial answer/);
  const history = await readAppHistory(db, sessionId);
  assert.ok(history);
  assert.deepEqual(history.messages.map(message => message.role), ['assistant', 'error']);
  assert.match(history.messages[0].content, /Partial answer/);
  assert.equal(JSON.parse(history.messages[1].content).errorCode, 'chat.error.responseInterrupted');
  assert.ok(lifecycle.readPersistedGeneration(sessionId, generation.generationId));
});
