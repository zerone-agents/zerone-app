import { registerNativeFixtureSessions } from './native-session-fixture';
import assert from 'node:assert/strict';
import test from 'node:test';
import os from 'node:os';
import Database from 'better-sqlite3';
import { createAgent } from '@zerone-agent/agent-sdk';
import { initDb } from '../../lib/db/migrations';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';

test('compact before first checkpoint and subsequent compact retain originals in SQLite history', async t => {
  const db = new Database(':memory:'); db.pragma('foreign_keys=ON'); initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES ('compact')");
  registerNativeFixtureSessions(db);
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { stream?: boolean };
    if (++requests === 1) return new Response(JSON.stringify({ error: { message: 'maximum context length exceeded', code: 'context_length_exceeded' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    if (!body.stream) return Response.json({ choices: [{ message: { role: 'assistant', content: 'summary of original' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    return new Response('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'answer' }, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  const runtime = await createAppSessionRuntime('compact', 'g', { db });
  const agent = createAgent({ cwd: os.homedir(), apiType: 'openai-completions', apiKey: 'test', baseURL: 'https://sdk-test.invalid/v1', model: 'test', settingSources: [], agent: { description: 'test', prompt: '', capabilities: { allowedTools: [] } }, ...runtime.agentOptions });
  runtime.attach(agent);
  try {
    await runtime.run(async () => {
      assert.notEqual((await agent.prompt('original before any checkpoint')).is_error, true);
      assert.notEqual((await agent.prompt('second original')).is_error, true);
      assert.equal((await agent.compact({ protectedQueries: 0, toolProtectedQueries: 0 })).compacted, true);
    });
    await runtime.close();
    const id = runtime.agentOptions.sessionId!;
    const state = await runtime.store.loadSession(id);
    assert.ok(state);
    const history = await runtime.store.loadHistory(id, state.currentBranchId);
    const users = history.records.filter(record => record.message.role === 'user');
    assert.equal(users.length, 2);
    assert.ok(users.some(record => JSON.stringify(record.message.content).includes('original before any checkpoint')));
    assert.ok(users.some(record => JSON.stringify(record.message.content).includes('second original')));
    assert.ok(Number(db.prepare("SELECT count(*) FROM sdk_message_records WHERE kind='summary'").pluck().get()) >= 2);
  } finally { await runtime.close(); db.close(); }
});
