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
import { recordSessionError } from '../../lib/session-store/events';
import { updateProvider } from '../../lib/provider-service';
import fs from 'node:fs';
import path from 'node:path';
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


function sseToolCall(name: string, args: Record<string, unknown>): Response {
  const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{
      index: 0, id: 'call_' + crypto.randomUUID(), type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    }] }, finish_reason: null }] };
  const end = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] };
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
test('#376 progress text + unresolved Write or Read-without-final never reports completed', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应重跑'); });

  const progressWrite = await makeParent({ messages: [
    { message: { role: 'assistant', content: [
      { type: 'text', text: '正在处理' },
      { type: 'tool_use', id: 'pw-1', name: 'Write', input: { file_path: '/tmp/pw' } },
    ] } },
  ] });
  markInterrupted(progressWrite.db, progressWrite.id, progressWrite.parentGenerationId);
  const pwRes = await POST(continueReq(progressWrite.id, progressWrite.parentGenerationId));
  const pwBody = await pwRes.json() as { code?: string };
  assert.equal(pwRes.status, 409, JSON.stringify(pwBody));
  assert.equal(pwBody.code, 'SIDE_EFFECT_RESULT_UNKNOWN');
  const pwRow = progressWrite.db.prepare('SELECT business_outcome,commit_token FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(progressWrite.id, progressWrite.parentGenerationId) as { business_outcome: string; commit_token: string | null };
  assert.notEqual(pwRow.business_outcome, 'completed');
  assert.equal(pwRow.commit_token, null);
  assert.equal(calls, 0);

  // Read result exists but there is no final assistant answer; terminalized
  // pre-terminal proof must not be graded completed just because text existed.
  const readOnly = await makeParent({ messages: [
    { message: { role: 'assistant', content: [
      { type: 'text', text: '正在读取' },
      { type: 'tool_use', id: 'ro-1', name: 'Read', input: { file_path: '/tmp/ro' } },
    ] } },
    { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ro-1', content: 'read ok' }] } },
  ] });
  new StreamGenerationStore(readOnly.db).markGenerationTerminal(readOnly.id, readOnly.parentGenerationId, 10);
  const roRes = await POST(continueReq(readOnly.id, readOnly.parentGenerationId));
  const roBody = await roRes.json() as { code?: string };
  assert.equal(roRes.status, 409, JSON.stringify(roBody));
  assert.notEqual(roBody.code, 'ALREADY_COMPLETED');
  assert.equal(calls, 0);
});

test('#377 same-ID provider base_url/agent prompt drift rejected; key rotation excluded from digest', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('配置未变'); });

  const providerDrift = await makeParent();
  markInterrupted(providerDrift.db, providerDrift.id, providerDrift.parentGenerationId);
  updateProvider(providerDrift.providerId, { base_url: 'https://changed.invalid/v1' } as never);
  const pRes = await POST(continueReq(providerDrift.id, providerDrift.parentGenerationId));
  assert.equal(pRes.status, 409);
  assert.equal((await pRes.json()).code, 'BOUND_PROVIDER_CONFIG_CHANGED');
  assert.equal(calls, 0);

  // Rotating api_key keeps canonical non-sensitive digest unchanged and can dispatch.
  const keyRotation = await makeParent();
  markInterrupted(keyRotation.db, keyRotation.id, keyRotation.parentGenerationId);
  const digestBefore = keyRotation.db.prepare('SELECT bound_provider_digest FROM stream_generations WHERE session_id=? AND generation_id=?')
    .pluck().get(keyRotation.id, keyRotation.parentGenerationId);
  updateProvider(keyRotation.providerId, { api_key: 'rotated-secret-value' } as never);
  const digestAfter = keyRotation.db.prepare('SELECT bound_provider_digest FROM stream_generations WHERE session_id=?')
    .pluck().get(keyRotation.id);
  assert.equal(digestAfter, digestBefore);
  assert.equal(String(digestAfter).includes('rotated-secret-value'), false);
  const kRes = await POST(continueReq(keyRotation.id, keyRotation.parentGenerationId));
  assert.equal(kRes.status, 200, JSON.stringify(await kRes.clone().json()));
  await waitCollect(keyRotation.id);
  assert.equal(calls, 1);

  const agentId = 'drift-agent-' + crypto.randomUUID();
  saveAgentConfigs([{ id: agentId, config: {
    title: '只读专家', description: { en: 'ro', zh: '只读' },
    systemPrompt: 'ORIGINAL_PROMPT', allowedTools: ['Read', 'SessionSearch'],
    permissionMode: 'auto', maxTurns: 20, defaultSkills: [],
  } }]);
  const agentDrift = await makeParent({ agentId });
  markInterrupted(agentDrift.db, agentDrift.id, agentDrift.parentGenerationId);
  saveAgentConfigs([{ id: agentId, config: {
    title: '只读专家', description: { en: 'ro', zh: '只读' },
    systemPrompt: 'CHANGED_PROMPT', allowedTools: ['Bash', 'Write'],
    permissionMode: 'auto', maxTurns: 20, defaultSkills: [],
  } }]);
  const aRes = await POST(continueReq(agentDrift.id, agentDrift.parentGenerationId));
  assert.equal(aRes.status, 409);
  assert.equal((await aRes.json()).code, 'BOUND_AGENT_CONFIG_CHANGED');
  assert.equal(calls, 1);
});

test('#383 pending approval SQLite-space expiry parsed explicitly; no claim before approval; claimed resumes after approval', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('审批后继续'); });

  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);
  const expires = new Date(Date.now() + 30 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
  parent.db.prepare(`INSERT INTO permission_requests
    (id,session_id,sdk_session_id,tool_name,tool_input,status,expires_at)
    VALUES (?,?,?,?,?,'pending',?)`)
    .run('perm-' + crypto.randomUUID(), parent.id, parent.sdkSessionId, 'Write', '{}', expires);
  const blocked = await POST(continueReq(parent.id, parent.parentGenerationId));
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, 'PENDING_PERMISSION');
  assert.equal(parent.db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id=?').pluck().get(parent.id), 0);
  assert.equal(calls, 0);
  parent.db.prepare("UPDATE permission_requests SET status='allow', resolved_at=datetime('now') WHERE session_id=?")
    .run(parent.id);
  const ok = await POST(continueReq(parent.id, parent.parentGenerationId));
  assert.equal(ok.status, 200, JSON.stringify(await ok.clone().json()));
  await waitCollect(parent.id);
  assert.equal(calls, 1);

  // New approval arriving after claim registration leaves the claim resumable
  // and dispatches the SAME C once the approval is handled.
  const mid = await makeParent();
  markInterrupted(mid.db, mid.id, mid.parentGenerationId);
  const store = new ContinueClaimStore(mid.db);
  const prepared = store.prepareManualClaim({ sessionId: mid.id, parentGenerationId: mid.parentGenerationId });
  mid.db.prepare(`INSERT INTO permission_requests
    (id,session_id,sdk_session_id,tool_name,tool_input,status,expires_at)
    VALUES (?,?,?,?,?,'pending',?)`)
    .run('perm2-' + crypto.randomUUID(), mid.id, mid.sdkSessionId, 'Write', '{}', expires);
  const midBlock = store.dispatchClaim({ sessionId: mid.id, parentGenerationId: mid.parentGenerationId });
  assert.equal(midBlock.dispatched, false);
  assert.equal(midBlock.blockCode, 'PENDING_PERMISSION');
  assert.equal(midBlock.claim?.status, 'claimed');
  mid.db.prepare("UPDATE permission_requests SET status='allow', resolved_at=datetime('now') WHERE session_id=?")
    .run(mid.id);
  const midDispatch = store.dispatchClaim({ sessionId: mid.id, parentGenerationId: mid.parentGenerationId });
  assert.equal(midDispatch.dispatched, true);
  assert.equal(midDispatch.claim?.child_generation_id, prepared.claim.child_generation_id);
  assert.equal(midDispatch.claim?.dispatch_attempts, 1);
});

test('#381 cross-process stop before continuation Write tool execution blocks side effect; control writes once', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const marker = path.join(process.env.ZERONE_DATA_DIR!, 'stopped-write-' + crypto.randomUUID() + '.txt');

  const runOne = async (stop: boolean) => {
    const parent = await makeParent();
    markInterrupted(parent.db, parent.id, parent.parentGenerationId);
    parent.db.prepare("UPDATE chat_sessions SET permission_profile='full_access' WHERE id=?").run(parent.id);
    let calls = 0;
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const firstStartedPromise = new Promise<void>(resolve => { firstStarted = resolve; });
    const releaseFirstPromise = new Promise<void>(resolve => { releaseFirst = resolve; });
    const originalFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      if (calls === 1) {
        firstStarted();
        await releaseFirstPromise;
        return sseToolCall('Write', { file_path: marker, content: 'x' });
      }
      return sseAnswer('完成');
    });
    const continuePromise = continuePOST(continueReq(parent.id, parent.parentGenerationId));
    await firstStartedPromise;
    const childId = parent.db.prepare('SELECT child_generation_id FROM session_continue_claims WHERE session_id=? AND parent_generation_id=?')
      .pluck().get(parent.id, parent.parentGenerationId) as string;
    if (stop) {
      parent.db.prepare("UPDATE stream_generations SET stop_intent='user_cancel', continuable=0 WHERE session_id=? AND generation_id=?")
        .run(parent.id, childId);
    }
    releaseFirst();
    const res = await continuePromise;
    assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
    await waitCollect(parent.id);
    try { void originalFetch; } catch { /* ignore */ }
    return { calls };
  };

  const stopped = await runOne(true);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(stopped.calls, 1);
  const control = await runOne(false);
  assert.equal(fs.existsSync(marker), true);
  assert.ok(control.calls >= 2);
  try { fs.unlinkSync(marker); } catch { /* ignore */ }
});
test('#379 shutdown drain before first packet never marks completed; truncated error evidence routes manual', async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({ name: 'drain-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://drain.invalid/v1' });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('drain parent', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, id);
  let calls = 0;
  let started!: () => void;
  const startedPromise = new Promise<void>(resolve => { started = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    calls++;
    started();
    return new Promise<Response>((_resolve, reject) => {
      const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      if (init?.signal?.aborted) onAbort();
      else init?.signal?.addEventListener('abort', onAbort, { once: true });
    });
  });
  const chat = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: id, content: '首包前关停', model: 'test-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
  }));
  assert.equal(chat.status, 200);
  await startedPromise;
  // Shutdown/drain equivalent: interrupt active stream locally and wait collector.
  getStreamRegistry().interrupt(id);
  await waitCollect(id);
  const row = db.prepare('SELECT generation_id,business_outcome,commit_token FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1')
    .get(id) as { generation_id: string; business_outcome: string; commit_token: string | null };
  assert.notEqual(row.business_outcome, 'completed');
  assert.equal(row.business_outcome, 'interrupted');
  const cont = await continuePOST(continueReq(id, row.generation_id));
  const body = await cont.json() as { code: string };
  assert.equal(cont.status, 409);
  assert.notEqual(body.code, 'ALREADY_COMPLETED');
  assert.equal(calls, 1);

  // Persisted truncation error evidence wins even with partial assistant text.
  const truncated = await makeParent({ messages: [
    { message: { role: 'assistant', content: [{ type: 'text', text: '半段文本' }] } },
  ] });
  markInterrupted(truncated.db, truncated.id, truncated.parentGenerationId);
  recordSessionError(truncated.db, truncated.id, truncated.parentGenerationId, 'truncated: stream ended early');
  const truncRes = await continuePOST(continueReq(truncated.id, truncated.parentGenerationId));
  const truncBody = await truncRes.json() as { code: string };
  assert.equal(truncRes.status, 409);
  assert.equal(truncBody.code, 'PARENT_FAILED_MANUAL_REQUIRED');
  assert.equal(calls, 1);
});

test('#387 same-parent retry reconciles sealed child evidence or gives explicit non-inProgress reason', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);
  const claims = new ContinueClaimStore(parent.db);
  const prepared = claims.prepareManualClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId });
  const childId = prepared.claim.child_generation_id!;
  // Simulate claim CAS dispatched, then C answered and sealed, then process
  // exited before terminal write/handoff.
  parent.db.prepare("UPDATE session_continue_claims SET status='dispatched', dispatched_at=? WHERE session_id=? AND parent_generation_id=?")
    .run(Date.now(), parent.id, parent.parentGenerationId);
  const runtime = await createAppSessionRuntime(parent.id, childId);
  const binding = { appSessionId: parent.id, sessionId: runtime.agentOptions.sessionId!, rootSessionId: runtime.agentOptions.sessionId! };
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding,
      { role: 'assistant', content: [{ type: 'text', text: '子代已完整答复' }] }, true));
  } finally {
    await runtime.close();
  }
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应重跑'); });
  const first = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const firstBody = await first.json() as Record<string, unknown>;
  assert.equal(first.status, 200, JSON.stringify(firstBody));
  assert.equal(firstBody.handedOff, true);
  assert.equal(firstBody.inProgress, false);
  const second = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const secondBody = await second.json() as Record<string, unknown>;
  assert.equal(second.status, 200, JSON.stringify(secondBody));
  assert.equal(secondBody.handedOff, true);
  assert.equal(calls, 0);

  // Dispatched claim with no producer/journal evidence -> explicit 409, not inProgress.
  const neverStarted = await makeParent();
  markInterrupted(neverStarted.db, neverStarted.id, neverStarted.parentGenerationId);
  const nsClaims = new ContinueClaimStore(neverStarted.db);
  const nsPrep = nsClaims.prepareManualClaim({ sessionId: neverStarted.id, parentGenerationId: neverStarted.parentGenerationId });
  neverStarted.db.prepare("UPDATE session_continue_claims SET status='dispatched', dispatched_at=? WHERE session_id=? AND parent_generation_id=?")
    .run(Date.now(), neverStarted.id, neverStarted.parentGenerationId);
  const nsRes = await continuePOST(continueReq(neverStarted.id, neverStarted.parentGenerationId));
  const nsBody = await nsRes.json() as Record<string, unknown>;
  assert.equal(nsRes.status, 409, JSON.stringify(nsBody));
  assert.equal(nsBody.inProgress, false);
  assert.equal(nsBody.code, 'CONTINUE_CHILD_NOT_STARTED_MANUAL_REQUIRED');
  assert.equal(nsPrep.claim.child_generation_id, nsBody.generationId);
  assert.equal(calls, 0);
});
test('#385 retry never bypasses original holder lock to finalize; stop ignores completed prior continuation', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: interruptPOST } = await import('../../app/api/chat/interrupt/route');
  const { acquireSessionLock, releaseSessionLock } = await import('../../lib/db/locks');

  // Lock busy retry must not reconcile/finalize C even when C looks complete.
  const busy = await makeParent();
  markInterrupted(busy.db, busy.id, busy.parentGenerationId);
  const busyClaims = new ContinueClaimStore(busy.db);
  const busyPrep = busyClaims.prepareManualClaim({ sessionId: busy.id, parentGenerationId: busy.parentGenerationId });
  const busyChild = busyPrep.claim.child_generation_id!;
  const dispatched = busyClaims.dispatchClaim({ sessionId: busy.id, parentGenerationId: busy.parentGenerationId });
  assert.equal(dispatched.dispatched, true);
  const runtime = await createAppSessionRuntime(busy.id, busyChild);
  const binding = { appSessionId: busy.id, sessionId: runtime.agentOptions.sessionId!, rootSessionId: runtime.agentOptions.sessionId! };
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding,
      { role: 'assistant', content: [{ type: 'text', text: '持有者仍在结算' }] }, true));
  } finally {
    await runtime.close();
  }
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应重跑'); });
  assert.equal(acquireSessionLock(busy.id, 'other-owner', 'external-process', 600), true);
  const lockedRetry = await continuePOST(continueReq(busy.id, busy.parentGenerationId));
  const lockedBody = await lockedRetry.json() as Record<string, unknown>;
  assert.equal(lockedRetry.status, 200, JSON.stringify(lockedBody));
  assert.equal(lockedBody.inProgress, true);
  assert.equal(lockedBody.handedOff, false);
  const childBefore = busy.db.prepare('SELECT commit_token FROM stream_generations WHERE session_id=? AND generation_id=?')
    .pluck().get(busy.id, busyChild);
  assert.equal(childBefore, null);
  releaseSessionLock(busy.id, 'other-owner');
  const unlockedRetry = await continuePOST(continueReq(busy.id, busy.parentGenerationId));
  const unlockedBody = await unlockedRetry.json() as Record<string, unknown>;
  assert.equal(unlockedRetry.status, 200, JSON.stringify(unlockedBody));
  assert.equal(unlockedBody.handedOff, true);
  assert.equal(unlockedBody.inProgress, false);
  assert.equal(calls, 0);

  // Completed C claim is synchronized to completed; stopping later normal B
  // must not rewrite C to user_cancel or list it as pending drain.
  const completedParent = await makeParent();
  markInterrupted(completedParent.db, completedParent.id, completedParent.parentGenerationId);
  let fetchCount = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    fetchCount++;
    if (fetchCount === 1) return sseAnswer('子代已完成');
    return new Promise<Response>((_resolve, reject) => {
      const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      if (init?.signal?.aborted) onAbort();
      else init?.signal?.addEventListener('abort', onAbort, { once: true });
    });
  });
  const cRes = await continuePOST(continueReq(completedParent.id, completedParent.parentGenerationId));
  assert.equal(cRes.status, 200);
  const cBody = await cRes.json() as { generationId: string };
  await waitCollect(completedParent.id);
  const claimAfterC = new ContinueClaimStore(completedParent.db).getClaim(completedParent.id, completedParent.parentGenerationId);
  assert.equal(claimAfterC?.status, 'completed');
  const cRowBefore = completedParent.db.prepare('SELECT stop_intent,business_outcome,commit_token FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(completedParent.id, cBody.generationId) as { stop_intent: string; business_outcome: string; commit_token: string | null };
  assert.equal(cRowBefore.business_outcome, 'completed');
  assert.ok(cRowBefore.commit_token);

  const chat = await (await import('../../app/api/chat/route')).POST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: completedParent.id, content: '普通消息B', model: 'test-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
  }));
  assert.equal(chat.status, 200);
  const deadline = Date.now() + 3000;
  while (fetchCount < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  const stopRes = await interruptPOST(interruptReq(completedParent.id));
  const stopBody = await stopRes.json() as { pendingChildGenerationIds?: string[]; targetGenerationId?: string };
  assert.equal(stopRes.status, 200);
  await waitCollect(completedParent.id);
  assert.equal(stopBody.pendingChildGenerationIds?.includes(cBody.generationId), false);
  const cRowAfter = completedParent.db.prepare('SELECT stop_intent,business_outcome,commit_token FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(completedParent.id, cBody.generationId) as typeof cRowBefore;
  assert.equal(cRowAfter.stop_intent, 'none');
  assert.equal(cRowAfter.business_outcome, 'completed');
  assert.equal(cRowAfter.commit_token, cRowBefore.commit_token);
  assert.equal(new ContinueClaimStore(completedParent.db).getClaim(completedParent.id, completedParent.parentGenerationId)?.status, 'completed');
});
