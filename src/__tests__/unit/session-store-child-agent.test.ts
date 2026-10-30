import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import Database from 'better-sqlite3';
import { runSubagent, DefaultToolServices, type LLMProvider } from '@zerone-agent/agent-sdk';
import { initDb } from '../../lib/db/migrations';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';

test('real child success, failure and cancellation keep transcripts under the parent SQLite root', async () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON'); initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('parent')");
  registerNativeFixtureSessions(db);
  const runtime = await createAppSessionRuntime('parent', 'generation', { db });
  const root = runtime.agentOptions.sessionId!;
  try {
    for (const outcome of ['completed', 'failed', 'aborted'] as const) {
      const abort = new AbortController();
      const provider: LLMProvider = {
        apiType: 'anthropic-messages',
        async createMessage() {
          if (outcome === 'failed') throw Object.assign(new Error('invalid request'), { status: 400 });
          return { content: [{ type: 'text', text: `child-${outcome}` }], stopReason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1, totalInputTokens: 1 } };
        },
        async *createMessageStream() {
          if (outcome === 'failed') throw Object.assign(new Error('invalid request'), { status: 400 });
          yield { type: 'text', index: 0, delta: `child-${outcome}` };
          yield { type: 'done', index: 0 };
        },
      };
      const child = await runtime.run(() => runSubagent({
        runtime: { provider, model: 'test', maxTokens: 100, cwd: os.homedir(), subprocessEnv: {}, settingSources: [], toolServices: new DefaultToolServices() },
        subAgents: { child: { description: 'child', prompt: '', capabilities: { allowedTools: [] } } },
        fallbackAgentId: 'child', mode: 'General', prompt: `request-${outcome}`, description: 'test', toolUseId: `tool-${outcome}`, taskIndex: 0,
        store: runtime.store, coordinator: runtime.coordinator,
        ownership: { rootSessionId: root, parentSessionId: root, parentToolUseId: `tool-${outcome}` },
        abortSignal: abort.signal,
        emitEvent(event) { if (outcome === 'aborted' && event.event.type === 'assistant') abort.abort(); },
      }));
      assert.equal(child.status, outcome, JSON.stringify(child));
      const state = await runtime.store.loadSession(child.sessionId);
      assert.ok(state?.branches.length);
      assert.equal(state.ownership.rootSessionId, root);
      assert.equal(state.ownership.parentSessionId, root);
      const history = await runtime.store.loadHistory(child.sessionId, state.currentBranchId);
      assert.ok(history.records.some(record => JSON.stringify(record.message.content).includes(`request-${outcome}`)));
      if (outcome !== 'failed') assert.ok(history.records.some(record => JSON.stringify(record.message.content).includes(`child-${outcome}`)));
    }
    assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(), 0);
    assert.equal(fs.readdirSync(os.homedir(), { recursive: true }).map(String).some(file => /(?:transcript|todos)\.json$/.test(file)), false);
  } finally { await runtime.close(); db.close(); }
});
