import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createAgent } from '@zerone-agent/agent-sdk';
import Database from 'better-sqlite3';
import { initDb } from '../../lib/db/migrations';
import { createSessionRuntime, type SessionRuntime } from '../../lib/session-store/runtime';
import { buildFinalPrompt } from '../../lib/agent-client/build-prompt';
import type { FileAttachment } from '../../types';

test('App attachments reach the SDK provider, audit log and subsequent query intact', async (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-input-'));
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON'); initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions (id) VALUES ('attachments')");
  const binding = { appSessionId: 'attachments', sessionId: 'sdk-attachments', rootSessionId: 'sdk-attachments' };
  const runtimes: SessionRuntime[] = [];
  t.after(async () => {
    try { for (const runtime of runtimes) await runtime.close(); }
    finally { db.close(); fs.rmSync(cwd, { recursive: true, force: true }); }
  });
  const requests: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    return new Response([
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }] }),
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      'data: [DONE]',
    ].join('\n\n') + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  const png = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: 'white' } }).png().toBuffer();
  const image: FileAttachment = { id: 'image', name: 'image.png', type: 'image/png', size: png.length, data: png.toString('base64') };
  const file: FileAttachment = { id: 'file', name: 'note.txt', type: 'text/plain', size: 5, data: Buffer.from('hello').toString('base64') };
  const runtime = await createSessionRuntime(binding, { appSessionId: 'attachments', generationId: 'first' }, { db });
  runtimes.push(runtime);
  const agent = createAgent({
    ...runtime.agentOptions,
    cwd, apiType: 'openai-completions', apiKey: 'test', baseURL: 'https://sdk-test.invalid/v1',
    model: 'test-model', settingSources: [], persistSession: true, includePartialMessages: true,
    agent: { description: 'test', prompt: '', capabilities: { allowedTools: [] } },
  });
  runtime.attach(agent);
  for (const files of [undefined, [file], [image], [image, file]]) {
    const input = await buildFinalPrompt({ prompt: 'inspect', files, useHistory: false, workingDirectory: cwd });
    const result = await runtime.run(() => agent.prompt(input));
    assert.notEqual(result.is_error, true, JSON.stringify(result));
    assert.equal(result.text, 'ok');
    const logged = agent.getMessageLog().filter((message) => message.type === 'user').at(-1);
    assert.deepEqual(logged?.message.content, input);
    if (Array.isArray(input)) {
      const block = input.find((candidate) => candidate.type === 'image');
      assert.ok(block && block.source.type === 'base64');
      assert.equal(block.source.media_type, 'image/jpeg');
      const metadata = await sharp(Buffer.from(block.source.data, 'base64')).metadata();
      assert.equal(metadata.width, 1536);
      assert.equal(metadata.height, 768);
    }
  }
  const uploads = fs.readdirSync(path.join(cwd, '.zerone-uploads'));
  const note = uploads.find((name) => name.endsWith('-note.txt'));
  assert.ok(note);
  assert.equal(fs.readFileSync(path.join(cwd, '.zerone-uploads', note), 'utf8'), 'hello');
  const continued = await runtime.run(() => agent.prompt('continue'));
  assert.equal(continued.text, 'ok');
  assert.equal(requests.length, 5);
  const lastRequest = JSON.stringify(requests.at(-1));
  assert.match(lastRequest, /image_url/);
  assert.match(lastRequest, /\.zerone-uploads/);
  assert.match(lastRequest, /continue/);
  const history = await agent.getMessageHistory();
  assert.ok(history.some((message) => Array.isArray(message.content) && message.content.some((block) => block.type === 'image')));
  const state = await runtime.store.loadSession(agent.getSessionId());
  assert.ok(state);
  const saved = await runtime.store.loadContext(agent.getSessionId(), state.currentBranchId);
  assert.deepEqual(saved, JSON.parse(JSON.stringify(history)));
  await runtime.close();
  const resumedRuntime = await createSessionRuntime(binding, { appSessionId: 'attachments', generationId: 'resumed' }, { db });
  runtimes.push(resumedRuntime);
  const resumed = createAgent({
    ...resumedRuntime.agentOptions,
    cwd, resume: agent.getSessionId(), apiType: 'openai-completions', apiKey: 'test',
    baseURL: 'https://sdk-test.invalid/v1', model: 'test-model', settingSources: [],
    includePartialMessages: true,
  });
  resumedRuntime.attach(resumed);
  assert.equal((await resumedRuntime.run(() => resumed.prompt('resume'))).text, 'ok');
  assert.match(JSON.stringify(requests.at(-1)), /image_url/);
  assert.match(JSON.stringify(requests.at(-1)), /\.zerone-uploads/);
});
