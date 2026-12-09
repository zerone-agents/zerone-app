import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { createAgent, type AgentOptions, type SDKResultMessage } from '@zerone-agent/agent-sdk';
import { initDb } from '../../lib/db/migrations';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { closeSessionRuntimes } from '../../lib/session-store/lifecycle';
import { getConversation, registerConversation, unregisterConversation } from '../../lib/conversation-registry';
import { registerNativeFixtureSessions } from './native-session-fixture';

test('a response interrupted after sleep can close and resume the same session without losing committed history', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'zerone-runtime-recovery-'));
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  initDb(db);
  db.exec("UPDATE sdk_store_control SET cutover_state='active'; INSERT INTO chat_sessions(id) VALUES('recovery')");
  registerNativeFixtureSessions(db);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const realNow = Date.now;
  let offset = 0;
  // Capture the same clock function in the store and renewal timer, then model
  // waking up after six minutes without any intervening heartbeat.
  t.mock.method(Date, 'now', () => realNow() + offset);
  let interrupted = false;
  const requests: string[] = [];
  const encoder = new TextEncoder();
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    requests.push(String(init?.body));
    if (interrupted) {
      offset = 360_000;
      let sent = false;
      return new Response(new ReadableStream({
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'Partial response.' }, finish_reason: null }] }) + '\n\n'));
          } else {
            controller.error(new TypeError('network connection lost during response'));
          }
        },
      }), { headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response([
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'Durable answer.' }, finish_reason: null }] }),
      'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      'data: [DONE]',
    ].join('\n\n') + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
  });
  const config: AgentOptions = {
    cwd: directory, apiType: 'openai-completions', apiKey: 'test-only',
    baseURL: 'https://no-network.invalid/v1', model: 'test', settingSources: [],
    enableFileRevert: false, includePartialMessages: true,
    agent: { description: 'probe', prompt: '', capabilities: { allowedTools: [] } },
  };
  let sdkId: string | undefined;
  for (const generationId of ['saved', 'interrupted', 'continued']) {
    interrupted = generationId === 'interrupted';
    const runtime = await createAppSessionRuntime('recovery', generationId, { db });
    if (sdkId) assert.equal(runtime.agentOptions.sessionId, sdkId);
    sdkId = runtime.agentOptions.sessionId;
    const abortController = new AbortController();
    // Release provider-side idle timers/listeners after this isolated request.
    t.after(() => abortController.abort());
    const agent = createAgent({ ...config, ...runtime.agentOptions, abortController });
    runtime.attach(agent);
    registerConversation('recovery', agent, runtime.close, () => runtime.isStopped);
    let result: SDKResultMessage | undefined;
    const run = () => runtime.run(async () => {
      for await (const event of agent.query(generationId === 'saved' ? 'Original question' : 'Continue')) {
        if (event.type === 'result') result = event;
      }
    });
    if (interrupted) {
      await assert.rejects(run(), /fencing: lease expired or identity mismatch/);
      assert.equal(result?.truncated, true);
      await assert.rejects(unregisterConversation('recovery'), /fencing/);
      assert.equal(db.prepare("SELECT count(*) FROM sdk_operation_journal WHERE state='prepared'").pluck().get(), 2);
      assert.equal(db.prepare("SELECT sealed FROM sdk_generation_control WHERE generation_id='interrupted'").pluck().get(), 0);
    } else {
      await run();
      assert.equal(result?.subtype, 'success');
      await unregisterConversation('recovery');
    }
    assert.equal(Boolean(getConversation('recovery')), false, 'Failed persistence must not leave a dead runtime registered');
    if (interrupted) assert.equal(runtime.isStopped, true);
    assert.equal(db.prepare('SELECT owner_id FROM sdk_root_leases').pluck().get(), null);
  }
  assert.match(requests.at(-1)!, /Original question/);
  assert.match(requests.at(-1)!, /Durable answer/);
  assert.equal(db.prepare("SELECT count(*) FROM sdk_operation_journal WHERE state='prepared'").pluck().get(), 2,
    'Failed writes remain available for recovery; they are not discarded or replayed over newer history');
  // Failed but stopped runtimes must not poison every future shutdown either.
  await closeSessionRuntimes();
});
