import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activateShutdownBatch,
  persistShutdownBatch,
  recordShutdownItemDrainResult,
  rotateAppBootState,
} from '@/lib/db/shutdown-batches';
import { readChatInterruptionState } from '@/lib/chat-interruption';

import { makeInterruptionParent as makeParent, markInterrupted, attachUnstartedChild } from './chat-interruption-test-helper';

test('clean interrupted generation exposes continue target without partial-output warning', async () => {
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.generationId);

  const state = readChatInterruptionState(parent.db, parent.id);
  assert.ok(state);
  assert.equal(state.generationId, parent.generationId);
  assert.equal(state.manualVerificationRequired, false);
  assert.equal(state.hasPartialOutput, false);
  assert.equal(state.autoResumeStatus, null);
  assert.equal(state.claimNeedsManualVerification, false);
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

test('CAS-failed zero-dispatch child redirects banner to original parent, which really continues', async t => {
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.generationId);
  const childId = attachUnstartedChild(parent.db, parent.id, parent.generationId, { status: 'rejected' });

  const state = readChatInterruptionState(parent.db, parent.id);
  assert.ok(state);
  assert.equal(state.generationId, parent.generationId, 'banner must point at parent P, not orphan child C');
  assert.notEqual(state.generationId, childId);
  assert.equal(state.hasPartialOutput, false);
  assert.equal(state.manualVerificationRequired, false);
  assert.equal(state.claimNeedsManualVerification, false);

  // Prove the banner's target really continues via the real route.
  const { POST } = await import('@/app/api/chat/continue/route');
  const { NextRequest } = await import('next/server');
  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    modelCalls += 1;
    const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta: { role: 'assistant', content: '手动恢复完成' }, finish_reason: null }] };
    const end = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const res = await POST(new NextRequest('http://localhost/api/chat/continue', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: parent.id, expectedGenerationId: state.generationId }),
  }));
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await res.json() as { started: boolean }).started, true);
  const deadline = Date.now() + 5000;
  while (modelCalls < 1 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(modelCalls, 1);
});

test('uncertain child claim never redirects to parent and never re-dispatches on continue', async t => {
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.generationId);
  const childId = attachUnstartedChild(parent.db, parent.id, parent.generationId, {
    status: 'uncertain', rejectReason: 'DISPATCH_UNCERTAIN',
  });

  const state = readChatInterruptionState(parent.db, parent.id);
  assert.ok(state);
  assert.equal(state.generationId, childId, 'uncertain claim must not be bypassed via parent redirect');
  assert.equal(state.claimNeedsManualVerification, true, 'uncertain claim warns before clicking continue');

  const { POST } = await import('@/app/api/chat/continue/route');
  const { NextRequest } = await import('next/server');
  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    modelCalls += 1;
    throw new Error('model must never be called for uncertain orphan child');
  });
  const res = await POST(new NextRequest('http://localhost/api/chat/continue', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: parent.id, expectedGenerationId: childId }),
  }));
  assert.equal(res.status, 409);
  assert.equal(modelCalls, 0);
  assert.equal(
    parent.db.prepare('SELECT status FROM session_continue_claims WHERE session_id=? AND parent_generation_id=?')
      .pluck().get(parent.id, parent.generationId),
    'uncertain',
  );
});

test('claimed (not yet rejected) child is never redirected to parent', async () => {
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.generationId);
  const childId = attachUnstartedChild(parent.db, parent.id, parent.generationId, { status: 'claimed', rejectReason: null });
  const state = readChatInterruptionState(parent.db, parent.id);
  assert.equal(state?.generationId, childId);
});
