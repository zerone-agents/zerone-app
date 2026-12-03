import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createAgent } from '@zerone-agent/agent-sdk';
import { initDb } from '../../lib/db/migrations';
import { createSessionRuntime, type SessionRuntime } from '../../lib/session-store/runtime';

interface CapturedRequest {
  stream?: boolean;
  messages: {
    role: string;
    content?: unknown;
    extra_content?: { google?: { thought_signature?: string } };
  }[];
}

test('Gemini message signatures survive App SQLite checkpoint and fresh Agent resume', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'sdk-message-signature-'));
  const filename = join(dir, 'session.sqlite');
  let db = new Database(filename);
  let runtime: SessionRuntime | undefined;
  t.after(async () => {
    try { await runtime?.close(); }
    finally { if (db.open) db.close(); rmSync(dir, { recursive: true, force: true }); }
  });
  db.pragma('foreign_keys=ON'); initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions (id) VALUES ('signature-app')");
  const signature = 'offline-gemini-message-signature';
  const requests: CapturedRequest[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)) as CapturedRequest);
    const first = requests.length === 1;
    const frames = [
      { choices: [{ index: 0, delta: { content: first ? 'signed answer' : 'follow-up answer' } }] },
      ...(first ? [{ choices: [{ index: 0, delta: { extra_content: { google: { thought_signature: signature } } } }] }] : []),
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ];
    return new Response(frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  });
  const config = {
    cwd: dir, apiType: 'openai-completions' as const, apiKey: 'fixture', baseURL: 'https://sdk-test.invalid/v1',
    model: 'gemini-fixture', settingSources: [], mcpServers: {}, includePartialMessages: true, enableFileRevert: false,
    agent: { description: 'fixture', prompt: '', capabilities: { allowedTools: [] } },
  };
  const binding = { appSessionId: 'signature-app', sessionId: 'signature-sdk', rootSessionId: 'signature-sdk' };
  runtime = await createSessionRuntime(binding, { appSessionId: binding.appSessionId, generationId: 'signed-query' }, { db });
  const firstAgent = createAgent({ ...config, ...runtime.agentOptions }); runtime.attach(firstAgent);
  const firstResult = await runtime.run(() => firstAgent.prompt('first question'));
  assert.notEqual(firstResult.is_error, true);
  assert.equal(firstResult.text, 'signed answer');
  await runtime.close(); runtime = undefined;
  db.close();

  // Reopen the database so the continuation cannot rely on the first Agent's
  // in-memory transcript or provider accumulator.
  db = new Database(filename); db.pragma('foreign_keys=ON');
  const savedSignature = db.prepare(`SELECT json_extract(message_json,'$.thought_signature') FROM sdk_message_records
    WHERE json_extract(message_json,'$.role')='assistant'`).pluck().get();
  assert.equal(savedSignature, signature);
  runtime = await createSessionRuntime(binding, { appSessionId: binding.appSessionId, generationId: 'resumed-query' }, { db });
  assert.equal(runtime.agentOptions.resume, binding.sessionId);
  const resumed = createAgent({ ...config, ...runtime.agentOptions }); runtime.attach(resumed);
  const result = await runtime.run(() => resumed.prompt('follow-up question'));
  assert.notEqual(result.is_error, true);
  assert.equal(result.text, 'follow-up answer');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].stream, true);
  assert.deepEqual(requests[1].messages.find(message => message.role === 'assistant'), {
    role: 'assistant', content: 'signed answer', extra_content: { google: { thought_signature: signature } },
  });
});
