import assert from 'node:assert/strict';
import test from 'node:test';
import { consumeStream } from '../../lib/bridge/conversation-engine/consume-stream';
import { getDb, StreamGenerationStore } from '../../lib/db';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { readAppHistory } from '../../lib/session-store/app-history';
import { settleStreamGeneration } from '../../lib/session-store/stream-settlement';
import { getStreamRegistry } from '../../lib/stream-registry';
import { translate } from '../../i18n';
import type { AgentRuntimeEvent } from '../../types';
import { registerNativeFixtureSessions } from './native-session-fixture';

const cases = [
  {
    name: 'success with truncated=true',
    sdkResult: { subtype: 'success', is_error: false, truncated: true },
    error: translate('en', 'chat.error.responseInterrupted'),
  },
  {
    name: 'truncated=true without a subtype',
    sdkResult: { is_error: false, truncated: true },
    error: translate('en', 'chat.error.responseInterrupted'),
  },
  {
    name: 'normal success',
    sdkResult: { subtype: 'success', is_error: false, truncated: false },
    error: '',
  },
  {
    name: 'ordinary SDK error details',
    sdkResult: { subtype: 'error_during_execution', is_error: true, errors: ['Provider connection failed.'] },
    error: 'Provider connection failed.',
  },
  {
    name: 'ordinary SDK error fallback',
    sdkResult: { subtype: 'error_during_execution', is_error: true },
    error: 'An error occurred during execution.',
  },
];

for (const scenario of cases) {
  test(`bridge preserves partial text and settles ${scenario.name} consistently`, async (t) => {
    const db = getDb();
    const sessionId = crypto.randomUUID();
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    db.prepare('INSERT INTO chat_sessions(id) VALUES (?)').run(sessionId);
    registerNativeFixtureSessions(db);
    const registry = getStreamRegistry();
    t.after(() => registry.dispose());
    const lifecycle = new StreamGenerationStore(db);
    const partials: string[] = [];
    let sdkSessionId = '';
    const { collectorStream, generation } = registry.register(sessionId, (_abort, generationId) => new ReadableStream<AgentRuntimeEvent>({
      async start(controller) {
        try {
          const runtime = await createAppSessionRuntime(sessionId, generationId);
          sdkSessionId = runtime.agentOptions.sessionId!;
          try {
            await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator,
              { appSessionId: sessionId, sessionId: sdkSessionId, rootSessionId: sdkSessionId },
              { role: 'assistant', content: 'Partial answer' }, true));
          } finally {
            await runtime.close();
          }
          controller.enqueue({ type: 'text', data: 'Partial ' });
          controller.enqueue({ type: 'text', data: 'answer' });
          controller.enqueue({ type: 'result', data: JSON.stringify({ ...scenario.sdkResult, session_id: sdkSessionId }) });
          controller.enqueue({ type: 'done', data: '' });
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    }), { sdkSessionId: '', lifecycle });

    // Use the same consumer and settlement boundary as Bridge processMessage.
    const result = await consumeStream({
      sessionId,
      stream: collectorStream,
      callbacks: { onPartialText: value => partials.push(value) },
    });
    await settleStreamGeneration(sessionId, generation, result.hasError ? result.errorMessage : undefined);

    assert.equal(result.responseText, 'Partial answer');
    assert.deepEqual(partials, ['Partial ', 'Partial answer']);
    assert.equal(result.sdkSessionId, sdkSessionId);
    assert.equal(result.hasError, !!scenario.error);
    assert.equal(result.errorMessage, scenario.error);
    assert.doesNotMatch(result.errorMessage, /Conversation error: success|"errorCode"/);
    const history = await readAppHistory(db, sessionId);
    assert.ok(history);
    const errors = history.messages.filter(message => message.role === 'error');
    assert.deepEqual(errors.map(message => message.content), scenario.error ? [scenario.error] : []);
    assert.ok(history.messages.some(message => message.role === 'assistant' && message.content.includes('Partial answer')));
    assert.ok(lifecycle.readPersistedGeneration(sessionId, generation.generationId));
  });
}
