import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createAgent } from '@zerone-agent/agent-sdk';
import { initDb } from '../../lib/db/migrations';
import { createSessionRuntime, runBackgroundAgent } from '../../lib/session-store/runtime';

test('real Agent checkpoints and resumes SQLite history without creating transcript files', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-agent-'));
  const previousHome = process.env.HOME;
  process.env.HOME = dir;
  const db = new Database(path.join(dir, 'test.db'));
  db.pragma('foreign_keys=ON'); initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions (id) VALUES ('app')");
  t.after(() => {
    db.close();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    requests.push(String(init?.body));
    if (requests.length === 1) {
      return new Response([
        'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'probe-call', type: 'function', function: { name: 'probe', arguments: '{}' } }] }, finish_reason: null }] }),
        'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
        'data: [DONE]',
      ].join('\n\n') + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response([
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'stored answer' }, finish_reason: null }] }),
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      'data: [DONE]',
    ].join('\n\n') + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  const config = {
    cwd: dir, apiType: 'openai-completions' as const, apiKey: 'test', baseURL: 'https://sdk-test.invalid/v1',
    model: 'test-model', settingSources: [], includePartialMessages: true,
    agent: { description: 'test', prompt: '', capabilities: { allowedTools: [] } },
  };
  const binding = { appSessionId: 'app', sessionId: 'sdk', rootSessionId: 'sdk' };
  const backgroundResult = await runBackgroundAgent({ kind: 'system', name: 'dreaming' }, { ...config, permissionMode: 'bypassPermissions',
    customTools: [{ name: 'probe', description: 'Probe result forwarding',
      inputSchema: { type: 'object', properties: {} }, isReadOnly: () => true,
      async call() { return { type: 'tool_result' as const, tool_use_id: '', content: 'probe completed' }; },
    }],
    agent: { ...config.agent, capabilities: { allowedTools: ['probe'] } },
  }, 'background maintenance', {}, { db });
  assert.equal(backgroundResult.text, 'stored answer');
  assert.equal(backgroundResult.is_error, false);
  assert.equal(backgroundResult.toolResults.length, 1);
  assert.equal(backgroundResult.toolResults[0].output, 'probe completed');
  const backgroundId = db.prepare("SELECT session_id FROM sdk_session_bindings WHERE app_session_id='system:dreaming'").pluck().get();
  assert.equal(db.prepare('SELECT count(*) FROM sdk_branch_records WHERE session_id=?').pluck().get(backgroundId), 4);
  assert.equal(db.prepare('SELECT count(*) FROM sdk_background_generations WHERE settled_at IS NOT NULL').pluck().get(), 1);
  const first = await createSessionRuntime(binding, { appSessionId: 'app', generationId: 'first' }, { db });
  const agent = createAgent({ ...config, ...first.agentOptions }); first.attach(agent);
  try {
    const result = await first.run(() => agent.prompt('original question'));
    assert.notEqual(result.is_error, true);
    assert.equal(result.text, 'stored answer');
  } finally { await first.close(); }
  const second = await createSessionRuntime(binding, { appSessionId: 'app', generationId: 'second' }, { db });
  const resumed = createAgent({ ...config, ...second.agentOptions }); second.attach(resumed);
  try {
    const result = await second.run(() => resumed.prompt('follow up'));
    assert.notEqual(result.is_error, true);
    assert.equal(result.text, 'stored answer');
    assert.match(requests.at(-1)!, /original question/);
    assert.match(requests.at(-1)!, /stored answer/);
    const state = await second.store.loadSession('sdk');
    assert.ok(state);
    const history = await second.store.loadHistory('sdk', state.currentBranchId);
    assert.equal(history.records.filter(record => record.message.role === 'user').length, 2);
    assert.equal(history.records.filter(record => record.message.role === 'assistant').length, 2);
    assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(), 0);
    const files = fs.readdirSync(dir, { recursive: true }).map(String);
    assert.equal(files.some(file => /(?:transcript|todos)\.json$/.test(file)), false);
  } finally { await second.close(); }
});
