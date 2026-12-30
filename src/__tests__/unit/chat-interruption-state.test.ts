import assert from 'node:assert/strict';
import test from 'node:test';
import type { NormalizedMessageParam } from '@zerone-agent/agent-sdk';
import { createProvider, createSession, getDb, StreamGenerationStore } from '@/lib/db';
import {
  activateShutdownBatch,
  persistShutdownBatch,
  recordShutdownItemDrainResult,
  rotateAppBootState,
} from '@/lib/db/shutdown-batches';
import { createAppSessionRuntime } from '@/lib/session-store/runtime';
import { appendSessionMessage } from '@/lib/session-store/operations';
import { readChatInterruptionState } from '@/lib/chat-interruption';

/** Real durable parent generation (sealed control, receipts, effective branch). */
async function makeParent(messages: NormalizedMessageParam[] = []) {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({
    name: 'interruption-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only',
    base_url: 'https://interruption-test.invalid/v1',
  });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('Interruption parent', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=? WHERE id=?').run(provider.id, 'test-model', id);
  const generationId = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(id, generationId, Date.now(), {
    clientMessageId: 'temp-' + crypto.randomUUID(), content: '原始指令A',
  }, { originKind: 'interactive' });
  const runtime = await createAppSessionRuntime(id, generationId);
  const sdkSessionId = runtime.agentOptions.sessionId!;
  const binding = { appSessionId: id, sessionId: sdkSessionId, rootSessionId: sdkSessionId };
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding,
      { role: 'user', content: '原始指令A' }, true));
    for (const message of messages) {
      await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding, message, true));
    }
  } finally {
    await runtime.close();
  }
  return { db, id, generationId };
}

function markInterrupted(db: ReturnType<typeof getDb>, id: string, generationId: string): void {
  db.prepare(`UPDATE stream_generations SET interrupted_at=?, business_outcome='interrupted', continuable=1
    WHERE session_id=? AND generation_id=?`).run(Date.now(), id, generationId);
}

test('clean interrupted generation exposes continue target without partial-output warning', async () => {
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.generationId);

  const state = readChatInterruptionState(parent.db, parent.id);
  assert.ok(state);
  assert.equal(state.generationId, parent.generationId);
  assert.equal(state.manualVerificationRequired, false);
  assert.equal(state.hasPartialOutput, false);
  assert.equal(state.autoResumeStatus, null);
  assert.ok(state.interruptedAt !== null);
});

test('partial assistant text requires manual verification and is never presented as final', async () => {
  const parent = await makeParent([{ role: 'assistant', content: '只输出了一半的正文' }]);
  markInterrupted(parent.db, parent.id, parent.generationId);

  const state = readChatInterruptionState(parent.db, parent.id);
  assert.ok(state);
  assert.equal(state.generationId, parent.generationId);
  assert.equal(state.hasPartialOutput, true);
  assert.equal(state.manualVerificationRequired, true);
});

test('user-cancelled, completed and running generations do not surface an interruption', async () => {
  const cancelled = await makeParent();
  markInterrupted(cancelled.db, cancelled.id, cancelled.generationId);
  cancelled.db.prepare("UPDATE stream_generations SET stop_intent='user_cancel' WHERE session_id=? AND generation_id=?")
    .run(cancelled.id, cancelled.generationId);
  assert.equal(readChatInterruptionState(cancelled.db, cancelled.id), null);

  const completed = await makeParent();
  completed.db.prepare("UPDATE stream_generations SET business_outcome='completed' WHERE session_id=? AND generation_id=?")
    .run(completed.id, completed.generationId);
  assert.equal(readChatInterruptionState(completed.db, completed.id), null);

  const running = await makeParent();
  assert.equal(readChatInterruptionState(running.db, running.id), null);
  assert.equal(readChatInterruptionState(running.db, 'missing-session'), null);
});

test('latest shutdown consume outcome is projected for the skipped auto-resume explanation', async () => {
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.generationId);
  const boot = rotateAppBootState(parent.db, 'boot-interruption-1');
  const now = Date.now();
  persistShutdownBatch(parent.db, {
    shutdownId: 'sd-interruption-1', bootId: boot.current_boot_id,
    intent: 'quit', source: 'before-quit', fromVersion: '2.5.1',
    globalAutoResume: true, accountKey: '["t1","u1"]',
    items: [{ processId: 'p1', sessionId: parent.id, generationId: parent.generationId, userDecision: 'vetoed' }],
    now: now - 1000, ttlMs: 60_000,
  });
  recordShutdownItemDrainResult(parent.db, {
    shutdownId: 'sd-interruption-1', processId: 'p1', sessionId: parent.id, generationId: parent.generationId,
    drainStatus: 'drained_with_proof', hasDurableProof: true, now: now - 500,
  });
  activateShutdownBatch(parent.db, 'sd-interruption-1', 'completed', now - 100, boot.current_boot_id);
  parent.db.prepare("UPDATE shutdown_batch_items SET consume_status='skipped_vetoed' WHERE shutdown_id='sd-interruption-1'").run();

  const state = readChatInterruptionState(parent.db, parent.id);
  assert.ok(state);
  assert.equal(state.autoResumeStatus, 'skipped_vetoed');
  // A vetoed-but-clean generation stays manually continuable.
  assert.equal(state.manualVerificationRequired, false);
});

test('vetoed clean interruption: real continue starts once and replay never re-dispatches', async t => {
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.generationId);
  const { POST } = await import('@/app/api/chat/continue/route');
  const { NextRequest } = await import('next/server');

  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    modelCalls += 1;
    const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta: { role: 'assistant', content: '续跑完成' }, finish_reason: null }] };
    const end = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const continueReq = () => new NextRequest('http://localhost/api/chat/continue', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: parent.id, expectedGenerationId: parent.generationId }),
  });

  const first = await POST(continueReq());
  assert.equal(first.status, 200);
  const firstBody = await first.json() as { started: boolean };
  assert.equal(firstBody.started, true);
  const deadline = Date.now() + 5000;
  while (modelCalls < 1 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(modelCalls, 1);

  // Replay (double click / retry) reuses the same claim and child: no new model call.
  const second = await POST(continueReq());
  assert.equal(second.status, 200);
  const secondBody = await second.json() as { started: boolean };
  assert.equal(secondBody.started, false);
  assert.equal(modelCalls, 1);
  assert.equal(parent.db.prepare('SELECT count(*) FROM stream_generations WHERE session_id=?').pluck().get(parent.id), 2);

  // Once the continuation owns the latest generation, the parent banner clears.
  assert.equal(readChatInterruptionState(parent.db, parent.id), null);
});

test('GET /interruption returns the durable generation state for the chat view', async () => {
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.generationId);
  const { GET } = await import('@/app/api/chat/sessions/[id]/interruption/route');

  const res = await GET(new Request(`http://localhost/api/chat/sessions/${parent.id}/interruption`), {
    params: Promise.resolve({ id: parent.id }),
  });
  assert.equal(res.status, 200);
  const body = await res.json() as { interruption: { generationId: string; manualVerificationRequired: boolean } };
  assert.equal(body.interruption.generationId, parent.generationId);
  assert.equal(body.interruption.manualVerificationRequired, false);

  const missing = await GET(new Request('http://localhost/api/chat/sessions/nope/interruption'), {
    params: Promise.resolve({ id: 'nope' }),
  });
  assert.equal(missing.status, 404);
});
