import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import Database from 'better-sqlite3';
import { runSubagent, DefaultToolServices, type LLMProvider } from '@zerone-agent/agent-sdk';
import { initDb } from '../../lib/db/migrations';
import { StreamGenerationStore } from '../../lib/db/stream-generations';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { finalizeGeneration } from '../../lib/session-store/generation';
import { readAppHistory, readGenerationMessages } from '../../lib/session-store/app-history';
import { recordCompactFailure } from '../../lib/session-store/events';
import { registerNativeFixtureSessions } from './native-session-fixture';

for (const childCommand of [false, true]) {
  test(`Task child records do not split the parent compact failure (child compact command=${childCommand})`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 10) });
    const db = new Database(':memory:'); db.pragma('foreign_keys=ON'); initDb(db);
    t.after(() => db.close());
    db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('parent')");
    registerNativeFixtureSessions(db);
    const lifecycle = new StreamGenerationStore(db);
    lifecycle.registerStreamGeneration('parent', 'generation', Date.now());
    const runtime = await createAppSessionRuntime('parent', 'generation', { db });
    const sid = runtime.agentOptions.sessionId!;
    const provider: LLMProvider = {
      apiType: 'anthropic-messages',
      async createMessage() {
        return { content: [{ type: 'text', text: 'Child answer' }], stopReason: 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1, totalInputTokens: 1 } };
      },
      async *createMessageStream() {
        yield { type: 'text', index: 0, delta: 'Child answer' };
        yield { type: 'done', index: 0 };
      },
    };
    try {
      await runtime.run(async () => {
        await runtime.coordinator.execute(sid, { kind: 'checkpoint', expectedRevision: null, changeSet: {
          kind: 'checkpoint', branchId: 'b', newRecords: [
            { recordId: 'u', actor: { kind: 'main' }, message: { id: 'u', role: 'user', content: 'Delegate work', timestamp: new Date().toISOString() } },
            { recordId: 'a', actor: { kind: 'main' }, message: { id: 'a', role: 'assistant',
              content: [{ type: 'tool_use', id: 'task-call', name: 'Task', input: { prompt: 'Child request' } }],
              timestamp: '2026-12-10T00:00:01.000Z' } },
          ],
        } });
        t.mock.timers.tick(2000);
        const child = await runSubagent({
          runtime: { provider, model: 'test', maxTokens: 100, cwd: os.homedir(), subprocessEnv: {}, settingSources: [], toolServices: new DefaultToolServices() },
          subAgents: { child: { description: 'child', prompt: '', capabilities: { allowedTools: [] } } },
          fallbackAgentId: 'child', mode: 'General', prompt: 'Child request', description: 'test', toolUseId: 'task-call', taskIndex: 0,
          store: runtime.store, coordinator: runtime.coordinator,
          ownership: { rootSessionId: sid, parentSessionId: sid, parentToolUseId: 'task-call' },
          abortSignal: new AbortController().signal, emitEvent() {},
        });
        assert.equal(child.status, 'completed');
        assert.notEqual(child.sessionId, sid);
        const childState = await runtime.store.loadSession(child.sessionId); assert.ok(childState);
        assert.equal(childState.ownership.rootSessionId, sid, 'a shared root is not a shared conversation');
        if (childCommand) {
          await runtime.coordinator.execute(child.sessionId, { kind: 'checkpoint', expectedRevision: childState.revision,
            changeSet: { kind: 'checkpoint', branchId: childState.currentBranchId, newRecords: [
              { recordId: 'child-command', actor: { kind: 'app-op' }, message: { id: 'compact-command:child', role: 'user', content: 'Child-only command', timestamp: new Date().toISOString() } },
            ] } });
        }
        t.mock.timers.tick(1000);
        await runtime.coordinator.execute(sid, { kind: 'checkpoint', expectedRevision: 1, changeSet: {
          kind: 'checkpoint', branchId: 'b', newRecords: [
            { recordId: 'result', actor: { kind: 'main' }, message: { id: 'result', role: 'user', timestamp: new Date().toISOString(),
              content: [{ type: 'tool_result', tool_use_id: 'task-call', content: 'Task completed' }] } },
          ],
        } });
        t.mock.timers.tick(1000);
        recordCompactFailure(db, 'parent', 'generation', 'Provider 400', { createdAt: new Date().toISOString() });
      });
    } finally { await runtime.close(); }
    lifecycle.markGenerationTerminal('parent', 'generation', 10);
    finalizeGeneration(db, { appSessionId: 'parent', generationId: 'generation' });
    const proof = lifecycle.readPersistedGeneration('parent', 'generation')!.proof;
    const references = db.prepare('SELECT * FROM sdk_generation_records ORDER BY ordinal').all();
    assert.ok(db.prepare('SELECT 1 FROM sdk_generation_records WHERE session_id<>?').get(sid), 'the real child shares generation persistence');

    const history = (await readAppHistory(db, 'parent'))!;
    const handoff = readGenerationMessages(db, 'parent', 'generation', proof.commitToken);
    assert.equal(handoff.status, 200);
    for (const messages of [history.messages, handoff.body.messages!]) {
      assert.equal(messages.length, 2, 'child user messages must not create a parent work boundary');
      assert.deepEqual(messages[1].sources?.map(source => source.recordId), ['a', 'result']);
      assert.ok(messages[1].sources?.every(source => source.sessionId === sid));
      assert.deepEqual(JSON.parse(messages[1].content).map((block: { type: string }) => block.type), ['tool_use', 'tool_result', 'compact']);
      assert.equal(messages[1].runtimeEventIds?.length, 1);
      assert.equal(messages[1].content.includes('Child answer'), false);
      assert.equal(messages[1].content.includes('Child-only command'), false);
    }
    assert.deepEqual(handoff.body.messages, history.messages);
    const page = (await readAppHistory(db, 'parent', { limit: 1 }))!;
    assert.deepEqual(page.messages, [history.messages[1]]);
    const previous = (await readAppHistory(db, 'parent', { limit: 1, cursor: page.nextCursor }))!;
    assert.deepEqual([...previous.messages, ...page.messages], history.messages);
    assert.deepEqual(db.prepare('SELECT * FROM sdk_generation_records ORDER BY ordinal').all(), references, 'projection must retain all child generation evidence');
  });
}
