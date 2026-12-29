import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import test from 'node:test';
import {
  createSession, createProvider, deleteProvider, closeDb, getDb,
  StreamGenerationStore, ContinueClaimStore,
} from '../../lib/db';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { resetStaleRuntimeState } from '../../lib/db/locks';
import { getPendingCollect } from '../../lib/pending-collects';
import { getStreamRegistry } from '../../lib/stream-registry';
import { stopMemoryService } from '../../lib/memory/service';
import { saveAgentConfigs } from '../../lib/db/agents';
import type { NormalizedMessageParam } from '@zerone-agent/agent-sdk';

function sseAnswer(text = '续跑完成'): Response {
  const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] };
  const end = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function continueReq(sessionId: string, parentGenerationId: string): NextRequest {
  return new NextRequest('http://localhost/api/chat/continue', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, expectedGenerationId: parentGenerationId }),
  });
}

function interruptReq(sessionId: string): NextRequest {
  return new NextRequest('http://localhost/api/chat/interrupt', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  });
}

async function makeParent(opts: {
  messages?: Array<{ message: NormalizedMessageParam; contextAppend?: boolean }>;
  agentId?: string;
} = {}) {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({
    name: 'p1-provider-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only',
    base_url: 'https://p1-test.invalid/v1',
  });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('P1 parent', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=? WHERE id=?').run(provider.id, 'test-model', id);
  if (opts.agentId) db.prepare('UPDATE chat_sessions SET agent_id=? WHERE id=?').run(opts.agentId, id);
  const parentGenerationId = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(id, parentGenerationId, Date.now(), {
    clientMessageId: 'temp-' + crypto.randomUUID(), content: '原始指令A',
  }, { originKind: 'interactive' });
  const runtime = await createAppSessionRuntime(id, parentGenerationId);
  const sdkSessionId = runtime.agentOptions.sessionId!;
  const binding = { appSessionId: id, sessionId: sdkSessionId, rootSessionId: sdkSessionId };
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding,
      { role: 'user', content: '原始指令A' }, true));
    for (const item of opts.messages ?? []) {
      await runtime.run(() => appendSessionMessage(
        runtime.store, runtime.coordinator, binding, item.message, item.contextAppend ?? true,
      ));
    }
  } finally {
    await runtime.close();
  }
  return { id, parentGenerationId, sdkSessionId, providerId: provider.id, db };
}

function markInterrupted(db: ReturnType<typeof getDb>, id: string, generationId: string): void {
  db.prepare(`UPDATE stream_generations SET interrupted_at=?, business_outcome='interrupted', continuable=1
    WHERE session_id=? AND generation_id=?`).run(Date.now(), id, generationId);
}

async function waitCollect(sessionId: string): Promise<void> {
  const pending = getPendingCollect(sessionId);
  assert.ok(pending, 'pending collector');
  await pending;
}

test.after(async () => {
  getStreamRegistry().dispose();
  await stopMemoryService();
  closeDb();
});

test('#57 original input proof, continuable flag, session lock before claim, and 8-way dedup', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  const { acquireSessionLock, releaseSessionLock } = await import('../../lib/db/locks');

  // Missing receipt: recovery/display draft must not borrow older A's ownership.
  const missing = await makeParent();
  markInterrupted(missing.db, missing.id, missing.parentGenerationId);
  missing.db.prepare('DELETE FROM session_input_receipts WHERE app_session_id=? AND generation_id=?')
    .run(missing.id, missing.parentGenerationId);
  missing.db.prepare(`INSERT OR REPLACE INTO session_input_recovery
    (app_session_id,generation_id,client_message_id,content,has_attachments) VALUES (?,?,?,?,0)`)
    .run(missing.id, missing.parentGenerationId, 'temp-' + crypto.randomUUID(), '未接收的新指令B');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer(); });
  const noReceipt = await POST(continueReq(missing.id, missing.parentGenerationId));
  const noReceiptBody = await noReceipt.json() as Record<string, unknown>;
  assert.equal(noReceipt.status, 409, JSON.stringify(noReceiptBody));
  assert.equal(noReceiptBody.code, 'ORIGINAL_INPUT_RECEIPT_MISSING');
  assert.equal(noReceiptBody.draftRecovered, true);
  assert.equal(calls, 0);
  assert.equal(missing.db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id=?').pluck().get(missing.id), 0);

  // continuable=0 while running must fail closed with zero child side effects.
  const notContinuable = await makeParent();
  markInterrupted(notContinuable.db, notContinuable.id, notContinuable.parentGenerationId);
  notContinuable.db.prepare('UPDATE stream_generations SET continuable=0 WHERE session_id=? AND generation_id=?')
    .run(notContinuable.id, notContinuable.parentGenerationId);
  const ncRes = await POST(continueReq(notContinuable.id, notContinuable.parentGenerationId));
  assert.equal(ncRes.status, 409);
  assert.equal((await ncRes.json()).code, 'PARENT_NOT_CONTINUABLE');

  // Session lock busy: zero claim/child and unchanged active generation.
  const locked = await makeParent();
  markInterrupted(locked.db, locked.id, locked.parentGenerationId);
  const activeBefore = locked.db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id=?').pluck().get(locked.id);
  assert.equal(acquireSessionLock(locked.id, 'external-holder', 'external-process', 600), true);
  const busyRes = await POST(continueReq(locked.id, locked.parentGenerationId));
  assert.equal(busyRes.status, 409);
  assert.equal((await busyRes.json()).code, 'SESSION_BUSY');
  assert.equal(locked.db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id=?').pluck().get(locked.id), 0);
  assert.equal(locked.db.prepare('SELECT count(*) FROM stream_generations WHERE session_id=?').pluck().get(locked.id), 1);
  assert.equal(locked.db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id=?').pluck().get(locked.id), activeBefore);
  releaseSessionLock(locked.id, 'external-holder');

  // 8 concurrent callers: one claim, one C, one model call.
  const concurrent = await makeParent();
  markInterrupted(concurrent.db, concurrent.id, concurrent.parentGenerationId);
  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { modelCalls++; return sseAnswer('并发唯一回答'); });
  const responses = await Promise.all(Array.from({ length: 8 }, () => POST(continueReq(concurrent.id, concurrent.parentGenerationId))));
  const bodies = await Promise.all(responses.map(response => response.json())) as Array<Record<string, unknown>>;
  assert.equal(responses[0].status, 200, JSON.stringify(bodies));
  assert.equal(bodies.filter(body => body.started === true).length, 1, JSON.stringify(bodies));
  assert.equal(new Set(bodies.map(body => body.generationId)).size, 1);
  await waitCollect(concurrent.id);
  assert.equal(modelCalls, 1);
  assert.equal(concurrent.db.prepare("SELECT count(*) FROM stream_generations WHERE session_id=? AND origin_kind='continuation'").pluck().get(concurrent.id), 1);
  assert.equal(concurrent.db.prepare("SELECT count(*) FROM session_input_receipts WHERE app_session_id=? AND generation_id<>?").pluck().get(concurrent.id, concurrent.parentGenerationId), 0);

  // A pre-existing claim cannot dispatch after parent has completed.
  const staleClaim = await makeParent({ messages: [{ message: { role: 'assistant', content: [{ type: 'text', text: '已完成A' }] } }] });
  markInterrupted(staleClaim.db, staleClaim.id, staleClaim.parentGenerationId);
  const claims = new ContinueClaimStore(staleClaim.db);
  claims.prepareManualClaim({ sessionId: staleClaim.id, parentGenerationId: staleClaim.parentGenerationId });
  staleClaim.db.prepare("UPDATE stream_generations SET interrupted_at=NULL, business_outcome='running' WHERE session_id=? AND generation_id=?")
    .run(staleClaim.id, staleClaim.parentGenerationId);
  new StreamGenerationStore(staleClaim.db).markGenerationTerminal(staleClaim.id, staleClaim.parentGenerationId, 4);
  const afterComplete = await POST(continueReq(staleClaim.id, staleClaim.parentGenerationId));
  assert.equal(afterComplete.status, 409);
  assert.equal(claims.dispatchClaim({ sessionId: staleClaim.id, parentGenerationId: staleClaim.parentGenerationId }).dispatched, false);
});

test('#59 side-effect pairing, synthetic abort, AskUserQuestion, and history-only result block; read placeholder request-only', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  const { projectMissingToolResults } = await import('../../lib/agent-client/tool-result-projection');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('只读结果'); });

  // Same ID reused by Write and Read with one result -> ambiguous / Write unknown.
  const shared = await makeParent({ messages: [
    { message: { role: 'assistant', content: [
      { type: 'tool_use', id: 'same-id', name: 'Write', input: { file_path: '/tmp/x' } },
      { type: 'tool_use', id: 'same-id', name: 'Read', input: { file_path: '/tmp/x' } },
    ] } },
    { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'same-id', content: 'ok' }] } },
  ] });
  markInterrupted(shared.db, shared.id, shared.parentGenerationId);
  const sharedRes = await POST(continueReq(shared.id, shared.parentGenerationId));
  assert.equal(sharedRes.status, 409);
  assert.equal((await sharedRes.json()).code, 'SIDE_EFFECT_RESULT_UNKNOWN');

  // Synthetic SDK abort error is not proof a side effect succeeded.
  const synthetic = await makeParent({ messages: [
    { message: { role: 'assistant', content: [{ type: 'tool_use', id: 'w-syn', name: 'Write', input: {} }] } },
    { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w-syn', content: 'Tool execution aborted by user' }] } },
  ] });
  markInterrupted(synthetic.db, synthetic.id, synthetic.parentGenerationId);
  const synRes = await POST(continueReq(synthetic.id, synthetic.parentGenerationId));
  assert.equal(synRes.status, 409);
  assert.equal((await synRes.json()).code, 'SIDE_EFFECT_RESULT_UNKNOWN');

  // AskUserQuestion missing result blocks confirmation-required.
  const question = await makeParent({ messages: [
    { message: { role: 'assistant', content: [{ type: 'tool_use', id: 'ask-1', name: 'AskUserQuestion', input: {} }] } },
  ] });
  markInterrupted(question.db, question.id, question.parentGenerationId);
  const questionRes = await POST(continueReq(question.id, question.parentGenerationId));
  assert.equal(questionRes.status, 409);
  assert.equal((await questionRes.json()).code, 'ASK_USER_CONFIRMATION_REQUIRED');

  // Real result exists only in history (contextAppend=false), not effective model context.
  const historyOnly = await makeParent({ messages: [
    { message: { role: 'assistant', content: [{ type: 'tool_use', id: 'w-hidden', name: 'Write', input: {} }] }, contextAppend: true },
    { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'w-hidden', content: 'wrote' }] }, contextAppend: false },
  ] });
  markInterrupted(historyOnly.db, historyOnly.id, historyOnly.parentGenerationId);
  const hiddenRes = await POST(continueReq(historyOnly.id, historyOnly.parentGenerationId));
  assert.equal(hiddenRes.status, 409);
  assert.equal((await hiddenRes.json()).code, 'SIDE_EFFECT_RESULT_UNKNOWN');
  assert.equal(calls, 0);

  // Direct projection with a late real result never duplicates placeholders.
  const projected = projectMissingToolResults([
    { role: 'assistant', content: [{ type: 'tool_use', id: 'r-late', name: 'Read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r-late', content: 'late ok' }] },
  ]);
  assert.equal(projected.missing.length, 0);
  assert.equal(JSON.stringify(projected.messages).includes('结果未知'), false);
});

test('#62 expert/provider/model/cwd fidelity and positive parity on real SDK first packet', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  const agentId = 'p1-readonly-' + crypto.randomUUID();
  saveAgentConfigs([{ id: agentId, config: {
    title: '只读专家', description: { en: 'readonly', zh: '只读' },
    systemPrompt: 'P1_EXPERT_PROMPT_MARKER', allowedTools: ['Read', 'SessionSearch'],
    permissionMode: 'auto', maxTurns: 20, defaultSkills: [],
  } }]);

  // Positive: first packet retains expert prompt, tools, model and cwd.
  const positive = await makeParent({ agentId });
  markInterrupted(positive.db, positive.id, positive.parentGenerationId);
  const bodies: Array<Record<string, unknown>> = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return sseAnswer('专家续跑');
  });
  const posRes = await POST(continueReq(positive.id, positive.parentGenerationId));
  assert.equal(posRes.status, 200, JSON.stringify(await posRes.clone().json()));
  await waitCollect(positive.id);
  assert.equal(bodies.length, 1);
  const firstBody = bodies[0];
  const toolNames = ((firstBody.tools ?? []) as Array<{ name?: string; function?: { name?: string } }>)
    .map(tool => tool.name ?? tool.function?.name);
  assert.ok(toolNames.includes('Read'), JSON.stringify(toolNames));
  assert.ok(!toolNames.includes('Write') && !toolNames.includes('Bash'), JSON.stringify(toolNames));
  assert.match(JSON.stringify(firstBody.system ?? firstBody.messages), /P1_EXPERT_PROMPT_MARKER/);
  assert.equal(firstBody.model, 'test-model');

  // Provider deletion -> zero dispatch, never another default provider.
  const deleted = await makeParent();
  markInterrupted(deleted.db, deleted.id, deleted.parentGenerationId);
  assert.equal(deleteProvider(deleted.providerId), true);
  const delRes = await POST(continueReq(deleted.id, deleted.parentGenerationId));
  assert.equal(delRes.status, 409);
  assert.equal((await delRes.json()).code, 'BOUND_PROVIDER_UNAVAILABLE');

  // Provider changed after parent -> zero dispatch.
  const changedProvider = await makeParent();
  markInterrupted(changedProvider.db, changedProvider.id, changedProvider.parentGenerationId);
  const other = createProvider({ name: 'other-' + crypto.randomUUID(), protocol: 'openai', api_key: 'x', base_url: 'https://other.invalid/v1' });
  changedProvider.db.prepare('UPDATE chat_sessions SET provider_id=? WHERE id=?').run(other.id, changedProvider.id);
  const cpRes = await POST(continueReq(changedProvider.id, changedProvider.parentGenerationId));
  assert.equal(cpRes.status, 409);
  assert.equal((await cpRes.json()).code, 'BOUND_PROVIDER_CHANGED');

  // Invalid cwd -> zero fallback to home.
  const badCwd = await makeParent();
  markInterrupted(badCwd.db, badCwd.id, badCwd.parentGenerationId);
  badCwd.db.prepare('UPDATE chat_sessions SET sdk_cwd=?, working_directory=? WHERE id=?')
    .run('/nonexistent-p1-dir/' + crypto.randomUUID(), '/nonexistent-p1-dir', badCwd.id);
  // Both session cwd and parent snapshot differ -> explicit cwd change/invalid.
  const cwdRes = await POST(continueReq(badCwd.id, badCwd.parentGenerationId));
  assert.equal(cwdRes.status, 409);
  assert.match(String((await cwdRes.json()).code), /^BOUND_CWD_/);
});

test('#66 three breakpoints: pre-terminal complete answer, post-terminal restart, and HTTP-failed parent', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');

  // Breakpoint 1: answer sealed, exit before terminal write -> handoff only.
  const beforeTerminal = await makeParent({ messages: [{ message: { role: 'assistant', content: [{ type: 'text', text: '完整回答一' }] } }] });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应重跑'); });
  const bp1 = await POST(continueReq(beforeTerminal.id, beforeTerminal.parentGenerationId));
  const bp1Body = await bp1.json() as { code: string; handedOff: boolean };
  assert.equal(bp1.status, 409);
  assert.equal(bp1Body.code, 'ALREADY_COMPLETED');
  assert.equal(bp1Body.handedOff, true);
  assert.ok(beforeTerminal.db.prepare('SELECT commit_token FROM stream_generations WHERE session_id=? AND generation_id=?')
    .pluck().get(beforeTerminal.id, beforeTerminal.parentGenerationId));

  // Breakpoint 2: terminal write then restart marks interrupted_at; continue
  // clears stale marker and performs a real handoff with commit_token/records.
  const afterTerminal = await makeParent({ messages: [{ message: { role: 'assistant', content: [{ type: 'text', text: '完整回答二' }] } }] });
  const store = new StreamGenerationStore(afterTerminal.db);
  store.markGenerationTerminal(afterTerminal.id, afterTerminal.parentGenerationId, 3);
  resetStaleRuntimeState();
  const bp2 = await POST(continueReq(afterTerminal.id, afterTerminal.parentGenerationId));
  const bp2Body = await bp2.json() as { code: string; handedOff: boolean };
  assert.equal(bp2.status, 409);
  assert.equal(bp2Body.code, 'ALREADY_COMPLETED');
  assert.equal(bp2Body.handedOff, true);
  assert.ok(store.readPersistedGeneration(afterTerminal.id, afterTerminal.parentGenerationId));
  assert.ok(afterTerminal.db.prepare('SELECT count(*) FROM sdk_generation_records WHERE app_session_id=? AND generation_id=?')
    .pluck().get(afterTerminal.id, afterTerminal.parentGenerationId));

  // Breakpoint 3: failed business outcome is never completed on manual entry.
  const failedParent = await makeParent();
  afterTerminal.db.prepare(`UPDATE stream_generations SET business_outcome='failed', continuable=1, interrupted_at=?
    WHERE session_id=? AND generation_id=?`).run(Date.now(), failedParent.id, failedParent.parentGenerationId);
  const bp3 = await POST(continueReq(failedParent.id, failedParent.parentGenerationId));
  const bp3Body = await bp3.json() as { code: string };
  assert.equal(bp3.status, 409);
  assert.equal(bp3Body.code, 'PARENT_FAILED_MANUAL_REQUIRED');
  assert.equal(calls, 0);
});

test('#72 ended=1 sealed=0 tail pending and empty journal both route to manual with zero replay', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer(); });

  for (const withPrepared of [true, false]) {
    const item = await makeParent();
    markInterrupted(item.db, item.id, item.parentGenerationId);
    item.db.prepare('UPDATE sdk_generation_control SET sealed=0 WHERE app_session_id=? AND generation_id=?')
      .run(item.id, item.parentGenerationId);
    item.db.prepare('UPDATE sdk_generation_producers SET ended=1 WHERE app_session_id=? AND generation_id=?')
      .run(item.id, item.parentGenerationId);
    if (withPrepared) {
      item.db.prepare(`INSERT INTO sdk_operation_journal
        (operation_id,session_id,fingerprint,prepared_json,app_session_id,generation_id,state,created_at)
        VALUES (?,?,?,?,?,?,'prepared',?)`)
        .run('op-unresolved-' + crypto.randomUUID(), item.sdkSessionId, 'fp', '{}', item.id, item.parentGenerationId, Date.now());
    }
    const res = await POST(continueReq(item.id, item.parentGenerationId));
    const body = await res.json() as { code: string; manualVerificationRequired?: boolean };
    assert.equal(res.status, 409);
    assert.equal(body.code, 'PARENT_UNSEALED_MANUAL_REQUIRED');
    assert.equal(body.manualVerificationRequired, true);
    assert.equal(item.db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id=?').pluck().get(item.id), 0);
  }
  assert.equal(calls, 0);
});

test('#68/#70/#72 stop persistence failure, cross-process persisted stop, accepted semantics and restart reason', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: interruptPOST } = await import('../../app/api/chat/interrupt/route');

  // stop_intent SQLite write failure -> explicit 500, claim unresolved, retry cannot start.
  const writeFail = await makeParent();
  markInterrupted(writeFail.db, writeFail.id, writeFail.parentGenerationId);
  const claim = new ContinueClaimStore(writeFail.db).prepareManualClaim({
    sessionId: writeFail.id, parentGenerationId: writeFail.parentGenerationId,
  }).claim;
  writeFail.db.exec(`CREATE TRIGGER reject_stop_intent BEFORE UPDATE OF stop_intent ON stream_generations
    WHEN NEW.stop_intent='user_cancel' BEGIN SELECT RAISE(ABORT, 'injected stop write failure'); END;`);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer(); });
  const failedStop = await interruptPOST(interruptReq(writeFail.id));
  const failedBody = await failedStop.json() as Record<string, unknown>;
  assert.equal(failedStop.status, 500);
  assert.equal(failedBody.stopped, false);
  assert.equal(failedBody.accepted, false);
  assert.equal(failedBody.code, 'STOP_INTENT_PERSIST_FAILED');
  writeFail.db.exec('DROP TRIGGER reject_stop_intent');
  const retryAfterFail = await continuePOST(continueReq(writeFail.id, writeFail.parentGenerationId));
  assert.equal(retryAfterFail.status, 409);
  assert.equal(calls, 0);
  assert.equal(claim.status, 'claimed');

  // Cross-process style stop via durable DB intent while holder has no local
  // registry/conversation: accepted=true, stopped=false (no false stopped claim).
  const remote = await makeParent();
  const remoteRes = await interruptPOST(interruptReq(remote.id));
  const remoteBody = await remoteRes.json() as Record<string, unknown>;
  assert.equal(remoteRes.status, 200);
  assert.equal(remoteBody.accepted, true);
  assert.equal(remoteBody.stopped, false);
  assert.equal(remoteBody.interrupted, false);

  // Running cross-process stop aborts holder while awaiting first packet and
  // does not pre-write interrupted_at; retry gets true terminal handoff status.
  const running = await makeParent();
  markInterrupted(running.db, running.id, running.parentGenerationId);
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    fetchCalls++;
    return new Promise<Response>((_resolve, reject) => {
      const onAbort = () => setTimeout(() => reject(new DOMException('Aborted', 'AbortError')), 80);
      if (init?.signal?.aborted) onAbort();
      else init?.signal?.addEventListener('abort', onAbort, { once: true });
    });
  });
  const startRes = await continuePOST(continueReq(running.id, running.parentGenerationId));
  assert.equal(startRes.status, 200);
  const childId = String((await startRes.json()).generationId);
  // Wait until the holder is actually awaiting the model response.
  const deadline = Date.now() + 3000;
  while (fetchCalls === 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(fetchCalls > 0, 'model request must be in flight before cross-process stop');
  // Persist stop in DB directly to simulate another process issuing stop.
  new ContinueClaimStore(running.db).recordUserStopIntent(running.id);
  await waitCollect(running.id);
  const childRow = running.db.prepare('SELECT interrupted_at,commit_token,business_outcome FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(running.id, childId) as { interrupted_at: number | null; commit_token: string | null; business_outcome: string };
  assert.equal(childRow.interrupted_at, null, 'started C must not pre-write interrupted_at');
  assert.ok(childRow.commit_token, 'late sealed C must be handed off with commit_token');
  assert.equal(childRow.business_outcome, 'interrupted');
  const lateRetry = await continuePOST(continueReq(running.id, running.parentGenerationId));
  const lateBody = await lateRetry.json() as Record<string, unknown>;
  assert.equal(lateRetry.status, 200, JSON.stringify(lateBody));
  assert.equal(lateBody.handedOff, true);
  assert.equal(lateBody.childCommitToken, childRow.commit_token);
  assert.equal(fetchCalls, 1);

  // Claimed-not-sent C interrupted on restart reports interruption, not user_cancel.
  const restart = await makeParent();
  markInterrupted(restart.db, restart.id, restart.parentGenerationId);
  new ContinueClaimStore(restart.db).prepareManualClaim({ sessionId: restart.id, parentGenerationId: restart.parentGenerationId });
  resetStaleRuntimeState();
  const restartRes = await continuePOST(continueReq(restart.id, restart.parentGenerationId));
  const restartBody = await restartRes.json() as { code: string };
  assert.equal(restartRes.status, 409);
  assert.equal(restartBody.code, 'CONTINUE_CHILD_INTERRUPTED_BEFORE_START');
  assert.equal(calls, 0);

  // Force-quit parent with ended=0 producer reports active/manual reason, not user_cancel.
  const forceQuit = await makeParent();
  forceQuit.db.prepare('UPDATE sdk_generation_producers SET ended=0 WHERE app_session_id=? AND generation_id=?')
    .run(forceQuit.id, forceQuit.parentGenerationId);
  const fqRes = await continuePOST(continueReq(forceQuit.id, forceQuit.parentGenerationId));
  assert.equal(fqRes.status, 409);
  assert.equal((await fqRes.json()).code, 'PARENT_STILL_ACTIVE');
});

test('#66 HTTP 400 through real /chat marks failed and manual continue never reports ALREADY_COMPLETED', async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({
    name: 'http400-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only',
    base_url: 'https://http400.invalid/v1',
  });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('HTTP400 parent', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, id);

  let httpCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    httpCalls++;
    return new Response(JSON.stringify({ error: { message: 'bad input', type: 'invalid_request_error' } }), {
      status: 400, headers: { 'content-type': 'application/json' },
    });
  });
  const chatRes = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      session_id: id, content: '会失败的请求', model: 'test-model',
      clientMessageId: 'temp-' + crypto.randomUUID(),
    }),
  }));
  assert.equal(chatRes.status, 200, await chatRes.clone().text());
  await waitCollect(id);
  const latest = db.prepare('SELECT generation_id,business_outcome,commit_token FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1')
    .get(id) as { generation_id: string; business_outcome: string; commit_token: string | null };
  assert.notEqual(latest.business_outcome, 'completed');
  assert.equal(latest.business_outcome, 'failed');

  const continueRes = await continuePOST(continueReq(id, latest.generation_id));
  const body = await continueRes.json() as { code: string };
  assert.equal(continueRes.status, 409);
  assert.equal(body.code, 'PARENT_FAILED_MANUAL_REQUIRED');
  assert.equal(httpCalls, 1);
});

test('#70 slow stop 2.1s after abort vs 1.5s forced close late-seals and hands off without interrupted_at', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: interruptPOST } = await import('../../app/api/chat/interrupt/route');
  const running = await makeParent();
  markInterrupted(running.db, running.id, running.parentGenerationId);
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    fetchCalls++;
    return new Promise<Response>((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const onAbort = () => {
        // Model/runtime closes 2.1s after abort — slower than 1.5s force-close.
        timer = setTimeout(() => resolve(sseAnswer('慢速停止后的迟到回答')), 2100);
        timer.unref?.();
      };
      if (init?.signal?.aborted) onAbort();
      else init?.signal?.addEventListener('abort', onAbort, { once: true });
    });
  });
  const startRes = await continuePOST(continueReq(running.id, running.parentGenerationId));
  assert.equal(startRes.status, 200);
  const childId = String((await startRes.json()).generationId);
  const deadline = Date.now() + 3000;
  while (fetchCalls === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(fetchCalls, 1);

  const stopRes = await interruptPOST(interruptReq(running.id));
  assert.equal(stopRes.status, 200);
  await waitCollect(running.id);
  // Also allow the holder's late 2.1s seal/collector persistence to settle.
  const settleDeadline = Date.now() + 8000;
  let row = running.db.prepare('SELECT interrupted_at,commit_token,business_outcome FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(running.id, childId) as { interrupted_at: number | null; commit_token: string | null; business_outcome: string };
  while (!row.commit_token && Date.now() < settleDeadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    row = running.db.prepare('SELECT interrupted_at,commit_token,business_outcome FROM stream_generations WHERE session_id=? AND generation_id=?')
      .get(running.id, childId) as typeof row;
  }
  assert.equal(row.interrupted_at, null);
  assert.ok(row.commit_token, JSON.stringify(row));

  const retry = await continuePOST(continueReq(running.id, running.parentGenerationId));
  const body = await retry.json() as Record<string, unknown>;
  assert.equal(retry.status, 200, JSON.stringify(body));
  assert.equal(body.handedOff, true);
  assert.equal(body.childCommitToken, row.commit_token);
  assert.equal(fetchCalls, 1);
});
