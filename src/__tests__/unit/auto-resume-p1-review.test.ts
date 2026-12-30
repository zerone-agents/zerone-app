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
import { resetShutdownGateForTests } from '../../lib/shutdown-gate';

test.beforeEach(() => resetShutdownGateForTests());
test.afterEach(() => resetShutdownGateForTests());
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
  providerId?: string;
} = {}) {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = opts.providerId
    ? { id: opts.providerId }
    : createProvider({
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

async function waitForStreamingContent(sessionId: string, expected: string, generationId?: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const snapshot = getStreamRegistry().getSnapshot(sessionId, generationId);
    if (snapshot?.streamingContent.includes(expected)) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`streaming content never arrived: ${expected}`);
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

  // continuable=0 on a non-clean/non-interrupted running row still fails closed.
  const notContinuable = await makeParent();
  notContinuable.db.prepare("UPDATE stream_generations SET continuable=0, business_outcome='running' WHERE session_id=? AND generation_id=?")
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
  new StreamGenerationStore(beforeTerminal.db).recordStreamEndEvidence(beforeTerminal.id, beforeTerminal.parentGenerationId, 'completed');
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
  store.recordStreamEndEvidence(afterTerminal.id, afterTerminal.parentGenerationId, 'completed');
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
  restart.db.prepare('UPDATE session_continue_claims SET owner=? WHERE session_id=?')
    .run('process:99999999:continue-claim:restarted', restart.id);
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
test('#379 #455 normal shutdown drain before first packet resumes manually once; truncated error evidence routes manual', async t => {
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
    if (calls === 1) {
      started();
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        if (init?.signal?.aborted) onAbort();
        else init?.signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    return sseAnswer('正常关停后手动续跑完成');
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
  const body = await cont.json() as { code?: string; started?: boolean; generationId?: string; handedOff?: boolean };
  assert.equal(cont.status, 200, JSON.stringify(body));
  assert.equal(body.started, true);
  assert.notEqual(body.code, 'ALREADY_COMPLETED');
  assert.ok(body.generationId);
  await waitCollect(id);
  assert.equal(calls, 2);
  const retry = await continuePOST(continueReq(id, row.generation_id));
  const retryBody = await retry.json() as { generationId?: string; started?: boolean; handedOff?: boolean };
  assert.equal(retry.status, 200, JSON.stringify(retryBody));
  assert.equal(retryBody.generationId, body.generationId);
  assert.notEqual(retryBody.started, true);
  assert.equal(calls, 2);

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
  assert.equal(calls, 2);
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
  new StreamGenerationStore(parent.db).recordStreamEndEvidence(parent.id, childId, 'completed');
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
  new StreamGenerationStore(busy.db).recordStreamEndEvidence(busy.id, busyChild, 'completed');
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

test('#402 same-parent in-flight retry returns original C read-only in-process and cross-process', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { acquireSessionLock, releaseSessionLock } = await import('../../lib/db/locks');

  const local = await makeParent();
  markInterrupted(local.db, local.id, local.parentGenerationId);
  let modelCalls = 0;
  let releaseFirst!: (response: Response) => void;
  let firstStarted!: () => void;
  const started = new Promise<void>(resolve => { firstStarted = resolve; });
  t.mock.method(globalThis, 'fetch', async () => {
    modelCalls++;
    firstStarted();
    return new Promise<Response>(resolve => { releaseFirst = resolve; });
  });
  const startedRes = await continuePOST(continueReq(local.id, local.parentGenerationId));
  assert.equal(startedRes.status, 200, await startedRes.clone().text());
  await started;
  const childId = String((await startedRes.clone().json()).generationId);
  const pendingFirst = getPendingCollect(local.id)!;
  for (let attempt = 0; attempt < 2; attempt++) {
    const retry = await continuePOST(continueReq(local.id, local.parentGenerationId));
    const body = await retry.json() as Record<string, unknown>;
    assert.equal(retry.status, 200, JSON.stringify(body));
    assert.equal(body.generationId, childId);
    assert.equal(body.childGenerationId, childId);
    assert.equal(body.inProgress, true);
    assert.notEqual(body.started, true);
  }
  assert.equal(modelCalls, 1, 'same-parent retry never starts a second model request');
  releaseFirst(sseAnswer('C 的唯一完整答复'));
  await pendingFirst;

  // Cross-process retry while another process holds the session lock and C is
  // waiting on its first packet returns the same C read-only.
  const cross = await makeParent();
  markInterrupted(cross.db, cross.id, cross.parentGenerationId);
  const claims = new ContinueClaimStore(cross.db);
  const prepared = claims.prepareManualClaim({ sessionId: cross.id, parentGenerationId: cross.parentGenerationId });
  assert.equal(claims.dispatchClaim({ sessionId: cross.id, parentGenerationId: cross.parentGenerationId }).dispatched, true);
  assert.equal(acquireSessionLock(cross.id, 'cross-process-holder', 'cross-process', 600), true);
  cross.db.prepare('UPDATE stream_generations SET holder_lock_id=? WHERE session_id=? AND generation_id=?')
    .run('cross-process-holder', cross.id, prepared.claim.child_generation_id!);
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const retry = await continuePOST(continueReq(cross.id, cross.parentGenerationId));
      const body = await retry.json() as Record<string, unknown>;
      assert.equal(retry.status, 200, JSON.stringify(body));
      assert.equal(body.generationId, prepared.claim.child_generation_id);
      assert.equal(body.inProgress, true);
      assert.notEqual(body.started, true);
    }
  } finally {
    releaseSessionLock(cross.id, 'cross-process-holder');
  }
  assert.equal(modelCalls, 1);
});

test('#403 half SSE shutdown, EOF truncation and C half-answer never report completed or resume A', async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: shutdownPOST } = await import('../../app/api/chat/shutdown/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({ name: 'partial-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://partial.invalid/v1' });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const prevToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  process.env.ZERONE_CRON_SHUTDOWN_TOKEN = 'partial-shutdown-token';
  t.after(() => {
    if (prevToken === undefined) delete process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
    else process.env.ZERONE_CRON_SHUTDOWN_TOKEN = prevToken;
  });

  const openHalfStream = (signal?: AbortSignal | null): Response => {
    const encoder = new TextEncoder();
    const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta: { role: 'assistant', content: '只说了半句' }, finish_reason: null }] };
    let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        bodyController = controller;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      },
    });
    signal?.addEventListener('abort', () => { try { bodyController?.close(); } catch { /* closed */ } }, { once: true });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };

  // 1. Half answer then /shutdown abort+drain.
  const { id } = createSession('half shutdown', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, id);
  let fetchCalls = 0;
  const shutdownFetch = t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    fetchCalls++;
    return openHalfStream(init?.signal);
  });
  const chat = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: id, content: '开始输出半句', model: 'test-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
  }));
  assert.equal(chat.status, 200);
  const collecting = getPendingCollect(id)!;
  await waitForStreamingContent(id, '只说了半句');
  const shutdown = await shutdownPOST(new Request('http://localhost/api/chat/shutdown', {
    method: 'POST', headers: { authorization: 'Bearer partial-shutdown-token' },
  }));
  assert.equal(shutdown.status, 200);
  await collecting;
  resetShutdownGateForTests(); // simulate restarted process after shutdown drain
  shutdownFetch.mock.restore();
  const afterShutdown = db.prepare('SELECT generation_id,business_outcome FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1')
    .get(id) as { generation_id: string; business_outcome: string };
  assert.notEqual(afterShutdown.business_outcome, 'completed', JSON.stringify(afterShutdown));
  const afterShutdownCont = await continuePOST(continueReq(id, afterShutdown.generation_id));
  const afterShutdownBody = await afterShutdownCont.json() as Record<string, unknown>;
  assert.equal(afterShutdownCont.status, 409, JSON.stringify(afterShutdownBody));
  assert.notEqual(afterShutdownBody.code, 'ALREADY_COMPLETED');
  assert.equal(fetchCalls, 1);

  // 2a. Real EOF without finish_reason/[DONE] -> SDK truncated result evidence.
  const eofSession = createSession('half eof', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, eofSession.id);
  let eofCalls = 0;
  const eofFetch = t.mock.method(globalThis, 'fetch', async () => {
    eofCalls++;
    const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'EOF 前只有这半句' }, finish_reason: null }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  });
  const eofChat = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: eofSession.id, content: '提前 EOF', model: 'test-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
  }));
  assert.equal(eofChat.status, 200);
  await waitCollect(eofSession.id);
  eofFetch.mock.restore();
  const eofRow = db.prepare('SELECT generation_id,business_outcome FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1')
    .get(eofSession.id) as { generation_id: string; business_outcome: string };
  assert.notEqual(eofRow.business_outcome, 'completed');
  const eofCont = await continuePOST(continueReq(eofSession.id, eofRow.generation_id));
  const eofBody = await eofCont.json() as { code?: string };
  assert.equal(eofCont.status, 409, JSON.stringify(eofBody));
  assert.equal(eofBody.code, 'PARENT_FAILED_MANUAL_REQUIRED');
  assert.equal(eofCalls, 1);

  // 2b. Exit before terminal write + restart generic marker: real truncated
  // evidence still wins; generic marker alone is ignored for complete answer.
  const exitParent = await makeParent({ messages: [{ message: { role: 'assistant', content: [{ type: 'text', text: '退出前已落库的半句' }] } }] });
  const exactTruncated = 'truncated: ' + JSON.stringify({ errorCode: 'chat.error.responseInterrupted' });
  recordSessionError(exitParent.db, exitParent.id, exitParent.parentGenerationId, exactTruncated);
  recordSessionError(exitParent.db, exitParent.id, exitParent.parentGenerationId, JSON.stringify({ errorCode: 'chat.error.responseInterrupted' }));
  markInterrupted(exitParent.db, exitParent.id, exitParent.parentGenerationId);

  const genericOnly = await makeParent({ messages: [{ message: { role: 'assistant', content: [{ type: 'text', text: '完整答复' }] } }] });
  new StreamGenerationStore(genericOnly.db).recordStreamEndEvidence(genericOnly.id, genericOnly.parentGenerationId, 'completed');
  recordSessionError(genericOnly.db, genericOnly.id, genericOnly.parentGenerationId, JSON.stringify({ errorCode: 'chat.error.responseInterrupted' }));
  markInterrupted(genericOnly.db, genericOnly.id, genericOnly.parentGenerationId);
  const { inspectGenerationTranscript } = await import('../../lib/session-store/generation');
  assert.equal(inspectGenerationTranscript(exitParent.db, { appSessionId: exitParent.id, generationId: exitParent.parentGenerationId }).hasFailureEvidence, true);
  assert.equal(inspectGenerationTranscript(genericOnly.db, { appSessionId: genericOnly.id, generationId: genericOnly.parentGenerationId }).hasFailureEvidence, false);
  const exitCont = await continuePOST(continueReq(exitParent.id, exitParent.parentGenerationId));
  const exitBody = await exitCont.json() as { code?: string };
  assert.equal(exitCont.status, 409);
  assert.equal(exitBody.code, 'PARENT_FAILED_MANUAL_REQUIRED');
  // Complete answer with only the generic marker: only handoff, zero model rerun.
  const genericCont = await continuePOST(continueReq(genericOnly.id, genericOnly.parentGenerationId));
  const genericBody = await genericCont.json() as Record<string, unknown>;
  assert.equal(genericCont.status, 409, JSON.stringify(genericBody));
  assert.equal(genericBody.code, 'ALREADY_COMPLETED');
  assert.equal(eofCalls, 1);

  // 3. Continuation C itself gets a half answer + shutdown; retry A must not
  // treat C as a completed continuation or launch another model call.
  const parentC = await makeParent();
  markInterrupted(parentC.db, parentC.id, parentC.parentGenerationId);
  let cCalls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    cCalls++;
    return openHalfStream(init?.signal);
  });
  const cStart = await continuePOST(continueReq(parentC.id, parentC.parentGenerationId));
  assert.equal(cStart.status, 200, await cStart.clone().text());
  const cId = String((await cStart.clone().json()).generationId);
  const cCollecting = getPendingCollect(parentC.id)!;
  await waitForStreamingContent(parentC.id, '只说了半句', cId);
  getStreamRegistry().interrupt(parentC.id);
  await cCollecting;
  const cRow = parentC.db.prepare('SELECT business_outcome,stop_intent FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(parentC.id, cId) as { business_outcome: string; stop_intent: string };
  assert.notEqual(cRow.business_outcome, 'completed');
  const retryA = await continuePOST(continueReq(parentC.id, parentC.parentGenerationId));
  const retryBody = await retryA.json() as Record<string, unknown>;
  assert.equal(retryA.status, 409, JSON.stringify(retryBody));
  assert.notEqual(retryBody.code, 'ALREADY_COMPLETED');
  assert.notEqual(retryBody.started, true);
  assert.equal(cCalls, 1, 'C half answer never triggers a second continuation model request');
});

test('#405 unsealed no-holder child is manual (not inProgress) and stale race re-reads claim', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);
  const claims = new ContinueClaimStore(parent.db);
  const prepared = claims.prepareManualClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId });
  const childId = prepared.claim.child_generation_id!;
  assert.equal(claims.dispatchClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId }).dispatched, true);
  // Simulate a producer row from a dead holder: ended=1, unsealed, C marked
  // interrupted, zero active locks/root leases.
  parent.db.prepare('INSERT INTO sdk_generation_control (app_session_id,generation_id,sealed) VALUES (?,?,0) ON CONFLICT(app_session_id,generation_id) DO UPDATE SET sealed=0')
    .run(parent.id, childId);
  parent.db.prepare('INSERT INTO sdk_generation_producers (app_session_id,generation_id,producer_id,ended) VALUES (?,?,?,1)')
    .run(parent.id, childId, 'dead-producer');
  parent.db.prepare('UPDATE stream_generations SET interrupted_at=?, business_outcome=?, terminal_seq=NULL, commit_token=NULL WHERE session_id=? AND generation_id=?')
    .run(Date.now(), 'interrupted', parent.id, childId);
  parent.db.prepare('DELETE FROM session_runtime_locks WHERE session_id=?').run(parent.id);
  parent.db.prepare(`UPDATE sdk_root_leases SET expires_at_ms=? WHERE owner_id IS NOT NULL AND root_session_id IN
    (SELECT root_session_id FROM sdk_session_bindings WHERE app_session_id=?)`).run(Date.now() - 1, parent.id);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应重跑'); });
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.equal(body.inProgress, false, JSON.stringify(body));
    assert.equal(body.manualVerificationRequired, true);
  }
  assert.equal(calls, 0);

  // Simulate another process preparing/completing its claim immediately after
  // the initial getClaim(A) returned undefined. The stale check must re-read.
  const race = await makeParent();
  markInterrupted(race.db, race.id, race.parentGenerationId);
  const originalGetClaim = ContinueClaimStore.prototype.getClaim;
  let injected = false;
  let inHook = false;
  let concurrentChildId = '';
  t.mock.method(ContinueClaimStore.prototype, 'getClaim', function(this: ContinueClaimStore, sessionId: string, parentGenerationId: string) {
    const result = originalGetClaim.call(this, sessionId, parentGenerationId);
    if (!inHook && !injected && parentGenerationId === race.parentGenerationId && !result) {
      injected = true;
      inHook = true;
      try {
        const prep = new ContinueClaimStore(race.db).prepareManualClaim({ sessionId, parentGenerationId });
        concurrentChildId = prep.claim.child_generation_id!;
      } finally { inHook = false; }
    }
    return result;
  });
  const raceRes = await continuePOST(continueReq(race.id, race.parentGenerationId));
  const raceBody = await raceRes.json() as Record<string, unknown>;
  assert.equal(raceRes.status, 200, JSON.stringify(raceBody));
  assert.notEqual(raceBody.code, 'STALE_EXPECTED_GENERATION');
  assert.equal(raceBody.generationId, concurrentChildId);
});

test('#407 resolve-to-register base_url drift is rejected and never sends to B; credential policy verified', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const providerA = createProvider({ name: 'drift-ab-' + crypto.randomUUID(), protocol: 'openai', api_key: 'key-a', base_url: 'https://a.invalid/v1' });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('drift ab', 'test-model', undefined, cwd, 'code', providerA.id);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(providerA.id, 'test-model', cwd, id);
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    urls.push(String(input));
    return sseAnswer('不应到达 B');
  });
  const originalRegister = StreamGenerationStore.prototype.registerStreamGeneration;
  let mutated = false;
  t.mock.method(StreamGenerationStore.prototype, 'registerStreamGeneration', function(this: StreamGenerationStore, sessionId: string, generationId: string, startedAt: number, input?: Parameters<StreamGenerationStore['registerStreamGeneration']>[3], metadata?: Parameters<StreamGenerationStore['registerStreamGeneration']>[4]) {
    if (!mutated && sessionId === id) {
      mutated = true;
      updateProvider(providerA.id, { base_url: 'https://b.invalid/v1' } as never);
    }
    return originalRegister.call(this, sessionId, generationId, startedAt, input, metadata);
  });
  const chatRes = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: id, content: '测试 A/B 绑定竞态', model: 'test-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
  }));
  const body = await chatRes.json() as Record<string, unknown>;
  assert.equal(chatRes.status, 409, JSON.stringify(body));
  assert.equal(body.code, 'BOUND_PROVIDER_CONFIG_CHANGED');
  assert.equal(mutated, true);
  assert.equal(urls.some(url => url.includes('b.invalid')), false, JSON.stringify(urls));
  assert.equal(urls.length, 0, 'registration rejected before any outbound request');

  // Keyless local service remains compatible; remote provider without required
  // credentials is rejected independently of the matching digest.
  const localProvider = createProvider({ name: 'keyless-local-' + crypto.randomUUID(), protocol: 'openai', api_key: '', base_url: 'http://127.0.0.1:54321/v1' });
  const local = await makeParent({ providerId: localProvider.id });
  markInterrupted(local.db, local.id, local.parentGenerationId);
  const localUrls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown) => { localUrls.push(String(url)); return sseAnswer('本地匿名续跑'); });
  const localRes = await continuePOST(continueReq(local.id, local.parentGenerationId));
  assert.equal(localRes.status, 200, await localRes.clone().text());
  await waitCollect(local.id);
  assert.ok(localUrls.some(url => url.includes('127.0.0.1:54321')));

  const remoteNoKey = createProvider({ name: 'remote-no-key-' + crypto.randomUUID(), protocol: 'openai', api_key: '', base_url: 'https://remote-no-key.invalid/v1' });
  const remote = await makeParent({ providerId: remoteNoKey.id });
  markInterrupted(remote.db, remote.id, remote.parentGenerationId);
  const beforeRemoteUrls = localUrls.length;
  const remoteRes = await continuePOST(continueReq(remote.id, remote.parentGenerationId));
  const remoteBody = await remoteRes.json() as { code?: string };
  assert.equal(remoteRes.status, 409, JSON.stringify(remoteBody));
  assert.equal(remoteBody.code, 'BOUND_PROVIDER_CREDENTIAL_REQUIRED');
  assert.equal(localUrls.length, beforeRemoteUrls);
});

test('#409 pending-approval claim survives periodic reconcile, reports waiting, and late stop ignores handed-off A', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: interruptPOST } = await import('../../app/api/chat/interrupt/route');
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);
  const db = parent.db;
  const permissionId = 'perm-wait-' + crypto.randomUUID();
  let insertedApproval = false;
  const originalDispatch = ContinueClaimStore.prototype.dispatchClaim;
  t.mock.method(ContinueClaimStore.prototype, 'dispatchClaim', function(this: ContinueClaimStore, input: Parameters<ContinueClaimStore['dispatchClaim']>[0]) {
    if (!insertedApproval && input.parentGenerationId === parent.parentGenerationId) {
      insertedApproval = true;
      db.prepare(`INSERT INTO permission_requests
        (id,session_id,sdk_session_id,tool_name,tool_input,status,expires_at)
        VALUES (?,?,?,?,?,'pending',?)`)
        .run(permissionId, input.sessionId, 'sdk', 'Write', '{}', new Date(Date.now() + 30 * 60 * 1000).toISOString());
    }
    return originalDispatch.call(this, input);
  });
  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { modelCalls++; return sseAnswer('审批后原 C 完成'); });
  const first = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const firstBody = await first.json() as Record<string, unknown>;
  assert.equal(first.status, 409, JSON.stringify(firstBody));
  assert.equal(firstBody.code, 'PENDING_PERMISSION');
  assert.equal(firstBody.pendingApproval, true);
  assert.equal(firstBody.waitingForApproval, true);
  assert.equal(firstBody.claimStatus, 'claimed');
  assert.equal(modelCalls, 0);
  const childId = String(firstBody.generationId);
  assert.ok(childId);

  // 31 seconds later: simulate periodic stale reconciliation with no active
  // process lock/root lease. Valid unexpired claim + pending permission must not
  // receive interrupted_at.
  db.prepare('DELETE FROM session_runtime_locks WHERE session_id=?').run(parent.id);
  db.prepare(`UPDATE sdk_root_leases SET expires_at_ms=? WHERE owner_id IS NOT NULL AND root_session_id IN
    (SELECT root_session_id FROM sdk_session_bindings WHERE app_session_id=?)`).run(Date.now() - 1, parent.id);
  new StreamGenerationStore(db).interruptUncommittedGenerations(Date.now() + 31_000, true);
  const duringWait = db.prepare('SELECT interrupted_at,state FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(parent.id, childId) as { interrupted_at: number | null; state: string };
  assert.equal(duringWait.interrupted_at, null, JSON.stringify(duringWait));

  const stillWaiting = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const stillWaitingBody = await stillWaiting.json() as Record<string, unknown>;
  assert.equal(stillWaiting.status, 409);
  assert.equal(stillWaitingBody.code, 'PENDING_PERMISSION');
  assert.equal(stillWaitingBody.generationId, childId);
  assert.equal(stillWaitingBody.pendingApproval, true);

  // Approve -> exact original C starts once, no child_interrupted error.
  db.prepare("UPDATE permission_requests SET status='allow' WHERE id=?").run(permissionId);
  const afterApproval = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const approvalBody = await afterApproval.json() as Record<string, unknown>;
  assert.equal(afterApproval.status, 200, JSON.stringify(approvalBody));
  assert.equal(approvalBody.started, true);
  assert.equal(approvalBody.generationId, childId);
  const collectingC = getPendingCollect(parent.id)!;
  await collectingC;
  assert.equal(modelCalls, 1);

  // Late stop after C handoff + client reconciliation must not rewrite A.
  const cRow = db.prepare('SELECT commit_token FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(parent.id, childId) as { commit_token: string | null };
  assert.ok(cRow.commit_token);
  new StreamGenerationStore(db).reconcileGeneration(parent.id, childId, cRow.commit_token!);
  const aBefore = db.prepare('SELECT stop_intent,business_outcome FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(parent.id, parent.parentGenerationId) as { stop_intent: string; business_outcome: string };
  assert.equal(aBefore.stop_intent, 'none');
  const lateStop = await interruptPOST(interruptReq(parent.id));
  assert.equal(lateStop.status, 200, await lateStop.clone().text());
  const aAfter = db.prepare('SELECT stop_intent,business_outcome FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(parent.id, parent.parentGenerationId) as typeof aBefore;
  assert.equal(aAfter.stop_intent, 'none', 'late stop never rewrites historical A to user_cancel');
  const afterLateStopRetry = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const afterLateStopBody = await afterLateStopRetry.json() as Record<string, unknown>;
  assert.notEqual(afterLateStopBody.code, 'PARENT_USER_CANCELLED', JSON.stringify(afterLateStopBody));
});

test('#411 omitted provider-default model is frozen and pre-start rejection closes C + active inventory', async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({ name: 'default-model-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-key', base_url: 'https://default-model.invalid/v1' });
  db.prepare(`INSERT INTO provider_models (id, provider_id, model_id, display_name, enabled)
    VALUES (?, ?, 'model-a', 'model-a', 1)`).run(crypto.randomUUID(), provider.id);
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('default model omitted', '', undefined, cwd, 'code', provider.id);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, '', cwd, id);

  const seenModels: unknown[] = [];
  let calls = 0;
  let signalFirstFetch!: () => void;
  const firstFetchStarted = new Promise<void>(resolve => { signalFirstFetch = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    calls++;
    const payload = JSON.parse(String(init?.body)) as { model?: string };
    seenModels.push(payload.model);
    if (calls === 1) {
      signalFirstFetch();
      return new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException('Aborted', 'AbortError'));
        if (init?.signal?.aborted) abort();
        else init?.signal?.addEventListener('abort', abort, { once: true });
      });
    }
    return sseAnswer('默认模型续跑成功');
  });
  const chat = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: id, content: '未指定模型', clientMessageId: 'temp-' + crypto.randomUUID() }),
  }));
  assert.equal(chat.status, 200, await chat.clone().text());
  const pendingA = getPendingCollect(id)!;
  // Wait until the first outbound model request is actually in flight; fixed
  // sleeps can lose the startup race under full-suite CI load.
  await Promise.race([
    firstFetchStarted,
    new Promise((_, reject) => setTimeout(() => reject(new Error('first model request did not start')), 5_000)),
  ]);
  getStreamRegistry().interrupt(id);
  await pendingA;
  const parentRow = db.prepare(`SELECT generation_id,bound_model,business_outcome FROM stream_generations
    WHERE session_id=? ORDER BY started_at DESC LIMIT 1`).get(id) as { generation_id: string; bound_model: string | null; business_outcome: string };
  assert.equal(parentRow.bound_model, 'model-a', JSON.stringify(parentRow));
  assert.deepEqual(seenModels, ['model-a']);
  const { resolveBoundContinuationConfig, readGenerationRow } = await import('../../lib/continuation-guards');
  const parentConfigRow = readGenerationRow(db, id, parentRow.generation_id)!;
  const boundDefault = resolveBoundContinuationConfig(db, id, parentConfigRow);
  assert.equal(boundDefault.ok, true, JSON.stringify(boundDefault));
  if (boundDefault.ok) assert.equal(boundDefault.config.model, 'model-a');
  // Real drift of the session model to a different model still refuses.
  db.prepare('UPDATE chat_sessions SET model=? WHERE id=?').run('model-b', id);
  const driftedModel = resolveBoundContinuationConfig(db, id, parentConfigRow);
  assert.equal(driftedModel.ok, false);
  if (!driftedModel.ok) assert.equal(driftedModel.code, 'BOUND_MODEL_CHANGED');
  db.prepare('UPDATE chat_sessions SET model=? WHERE id=?').run('model-a', id);

  // Drift injected after CAS (dispatchClaim returns dispatched) before send:
  // claim becomes rejected and C is synchronously closed/cleared in inventory.
  const rejected = await makeParent();
  markInterrupted(rejected.db, rejected.id, rejected.parentGenerationId);
  const originalDispatch = ContinueClaimStore.prototype.dispatchClaim;
  let injectedAfterCas = false;
  t.mock.method(ContinueClaimStore.prototype, 'dispatchClaim', function(this: ContinueClaimStore, input: Parameters<ContinueClaimStore['dispatchClaim']>[0]) {
    const result = originalDispatch.call(this, input);
    if (result.dispatched && input.parentGenerationId === rejected.parentGenerationId && !injectedAfterCas) {
      injectedAfterCas = true;
      updateProvider(rejected.providerId, { base_url: 'https://after-cas.invalid/v1' } as never);
    }
    return result;
  });
  const beforeCalls = calls;
  const rejectedRes = await continuePOST(continueReq(rejected.id, rejected.parentGenerationId));
  const rejectedBody = await rejectedRes.json() as Record<string, unknown>;
  assert.equal(rejectedRes.status, 409, JSON.stringify(rejectedBody));
  assert.equal(rejectedBody.code, 'BOUND_PROVIDER_CONFIG_CHANGED');
  const claimAfter = new ContinueClaimStore(rejected.db).getClaim(rejected.id, rejected.parentGenerationId);
  assert.equal(claimAfter?.status, 'rejected');
  assert.ok(claimAfter?.child_generation_id);
  const cId = claimAfter.child_generation_id;
  const childAfter = rejected.db.prepare('SELECT state,business_outcome FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(rejected.id, cId) as { state: string; business_outcome: string };
  assert.notEqual(childAfter.state, 'running');
  assert.notEqual(childAfter.business_outcome, 'running');
  const inventory = new StreamGenerationStore(rejected.db).listGenerationInventory(rejected.id);
  assert.notEqual(inventory.activeGeneration?.generationId, cId);
  assert.notEqual(inventory.activeGeneration?.state, 'running');
  assert.equal(calls, beforeCalls, 'model never called after rejected CAS');
});

test('#111 durable interruption evidence blocks completion inference and C terminal-write failure retry', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应重跑'); });
  const parent = await makeParent({ messages: [{ message: { role: 'assistant', content: [{ type: 'text', text: '只有半段文本' }] } }] });
  new StreamGenerationStore(parent.db).recordStreamEndEvidence(parent.id, parent.parentGenerationId, 'interrupted');
  const retry = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const body = await retry.json() as Record<string, unknown>;
  assert.equal(retry.status, 409, JSON.stringify(body));
  assert.equal(body.code, 'PARENT_INCOMPLETE_MANUAL_REQUIRED');
  assert.notEqual(body.code, 'ALREADY_COMPLETED');
  assert.equal(calls, 0);

  const childParent = await makeParent();
  markInterrupted(childParent.db, childParent.id, childParent.parentGenerationId);
  const claims = new ContinueClaimStore(childParent.db);
  const prepared = claims.prepareManualClaim({ sessionId: childParent.id, parentGenerationId: childParent.parentGenerationId });
  const childId = prepared.claim.child_generation_id!;
  childParent.db.prepare("UPDATE session_continue_claims SET status='dispatched', dispatched_at=? WHERE session_id=? AND parent_generation_id=?")
    .run(Date.now(), childParent.id, childParent.parentGenerationId);
  const runtime = await createAppSessionRuntime(childParent.id, childId);
  const binding = { appSessionId: childParent.id, sessionId: runtime.agentOptions.sessionId!, rootSessionId: runtime.agentOptions.sessionId! };
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding,
      { role: 'assistant', content: [{ type: 'text', text: 'C 的半段回答' }] }, true));
  } finally { await runtime.close(); }
  new StreamGenerationStore(childParent.db).recordStreamEndEvidence(childParent.id, childId, 'interrupted');
  const cRetry = await continuePOST(continueReq(childParent.id, childParent.parentGenerationId));
  const cBody = await cRetry.json() as Record<string, unknown>;
  assert.equal(cRetry.status, 409, JSON.stringify(cBody));
  assert.notEqual(cBody.code, 'ALREADY_COMPLETED');
  assert.notEqual(cBody.childBusinessOutcome, 'completed');
  const claimAfter = claims.getClaim(childParent.id, childParent.parentGenerationId);
  assert.notEqual(claimAfter?.status, 'completed');
  assert.equal(calls, 0);
});

test('#113 tool-round completion is not inherited by a half-answer next round', async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({ name: 'tool-half-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://tool-half.invalid/v1' });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const openHalfStream = (signal?: AbortSignal | null): Response => {
    const encoder = new TextEncoder();
    const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta: { role: 'assistant', content: '第二轮半句' }, finish_reason: null }] };
    let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        bodyController = controller;
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      },
    });
    signal?.addEventListener('abort', () => { try { bodyController?.close(); } catch { /* closed */ } }, { once: true });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };
  const ssePreambleTool = (name: string, args: Record<string, unknown>): Response => {
    const p = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta: { role: 'assistant', content: '先执行工具' }, finish_reason: null }] };
    const t = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_' + crypto.randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] };
    const end = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] };
    return new Response(`data: ${JSON.stringify(p)}\n\ndata: ${JSON.stringify(t)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  const makeSession = (title: string) => {
    const { id } = createSession(title, 'test-model', undefined, cwd);
    db.prepare("UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=?, permission_profile='full_access' WHERE id=?")
      .run(provider.id, 'test-model', cwd, id);
    return id;
  };
  const partialSession = makeSession('tool half');
  const partialMarker = path.join(cwd, 'tool-half-' + crypto.randomUUID() + '.txt');
  let partialFetch = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    partialFetch++;
    return partialFetch === 1 ? ssePreambleTool('Write', { file_path: partialMarker, content: 'once' }) : openHalfStream(init?.signal);
  });
  const chatRes = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: partialSession, content: '工具后半句', model: 'test-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
  }));
  assert.equal(chatRes.status, 200);
  const collecting = getPendingCollect(partialSession)!;
  await waitForStreamingContent(partialSession, '第二轮半句');
  getStreamRegistry().interrupt(partialSession);
  await collecting;
  assert.equal(partialFetch, 2);
  assert.equal(fs.existsSync(partialMarker), true);
  const partialRow = db.prepare('SELECT generation_id,business_outcome FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1')
    .get(partialSession) as { generation_id: string; business_outcome: string };
  assert.notEqual(partialRow.business_outcome, 'completed');
  const retry = await continuePOST(continueReq(partialSession, partialRow.generation_id));
  const retryBody = await retry.json() as Record<string, unknown>;
  assert.equal(retry.status, 409, JSON.stringify(retryBody));
  assert.notEqual(retryBody.code, 'ALREADY_COMPLETED');
  assert.equal(partialFetch, 2);

  const completeSession = makeSession('tool complete');
  const completeMarker = path.join(cwd, 'tool-complete-' + crypto.randomUUID() + '.txt');
  let completeFetch = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    completeFetch++;
    return completeFetch === 1
      ? sseToolCall('Write', { file_path: completeMarker, content: 'once' })
      : sseAnswer('最终完整答复');
  });
  const completeChat = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: completeSession, content: '工具后完整答复', model: 'test-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
  }));
  assert.equal(completeChat.status, 200);
  await waitCollect(completeSession);
  const completeRow = db.prepare('SELECT generation_id,business_outcome,commit_token FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1')
    .get(completeSession) as { generation_id: string; business_outcome: string; commit_token: string | null };
  assert.equal(completeRow.business_outcome, 'completed');
  const completeRetry = await continuePOST(continueReq(completeSession, completeRow.generation_id));
  const completeBody = await completeRetry.json() as Record<string, unknown>;
  assert.equal(completeRetry.status, 409, JSON.stringify(completeBody));
  assert.equal(completeBody.code, 'ALREADY_COMPLETED');
  assert.equal(completeFetch, 2);
  try { fs.unlinkSync(partialMarker); } catch { /* ignore */ }
  try { fs.unlinkSync(completeMarker); } catch { /* ignore */ }
});

test('#115 stop accepted during continuation preparation blocks claim, model and tools', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: interruptPOST } = await import('../../app/api/chat/interrupt/route');
  const { acquireSessionLock, releaseSessionLock } = await import('../../lib/db/locks');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应启动'); });
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);
  const lockId = 'continue-holder-' + crypto.randomUUID();
  assert.equal(acquireSessionLock(parent.id, lockId, 'continue', 600), true);
  try {
    const pending = continuePOST(continueReq(parent.id, parent.parentGenerationId));
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const prepCount = parent.db.prepare('SELECT count(*) FROM session_continue_preparations WHERE session_id=?')
        .pluck().get(parent.id) as number;
      if (prepCount > 0) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const stopRes = await interruptPOST(interruptReq(parent.id));
    const stopBody = await stopRes.json() as Record<string, unknown>;
    assert.equal(stopRes.status, 200, JSON.stringify(stopBody));
    assert.equal(stopBody.accepted, true);
    assert.equal(stopBody.targetGenerationId, null);
    releaseSessionLock(parent.id, lockId);
    const res = await pending;
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.equal(body.code, 'CONTINUE_STOPPED_BEFORE_START');
    assert.equal(body.started, false);
    assert.equal(calls, 0);
    assert.equal(parent.db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id=?').pluck().get(parent.id), 0);
  } finally {
    releaseSessionLock(parent.id, lockId);
  }

  // Stop arriving after the lock is acquired and context built (before claim).
  const second = await makeParent();
  markInterrupted(second.db, second.id, second.parentGenerationId);
  const originalGetClaim = ContinueClaimStore.prototype.getClaim;
  let injected = false;
  t.mock.method(ContinueClaimStore.prototype, 'getClaim', function(this: ContinueClaimStore, sessionId: string, parentGenerationId: string) {
    const result = originalGetClaim.call(this, sessionId, parentGenerationId);
    if (!injected && sessionId === second.id && parentGenerationId === second.parentGenerationId) {
      const held = second.db.prepare('SELECT 1 FROM session_runtime_locks WHERE session_id=? AND lock_id LIKE ?')
        .get(sessionId, 'continue-%');
      if (held) {
        injected = true;
        new ContinueClaimStore(second.db).recordUserStopIntent(sessionId);
      }
    }
    return result;
  });
  const stopped = await continuePOST(continueReq(second.id, second.parentGenerationId));
  const stoppedBody = await stopped.json() as Record<string, unknown>;
  assert.equal(stopped.status, 409, JSON.stringify(stoppedBody));
  assert.equal(stoppedBody.code, 'CONTINUE_STOPPED_BEFORE_START');
  assert.equal(calls, 0);
  assert.equal(second.db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id=?').pluck().get(second.id), 0);
});

test('#117 lock released on post-relock existing C return and expired continuation lock is re-acquired', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { acquireSessionLock, releaseSessionLock } = await import('../../lib/db/locks');

  // Post-relock existing-C return must not leak the lock.
  const race = await makeParent();
  markInterrupted(race.db, race.id, race.parentGenerationId);
  const holder = 'continue-holder-' + crypto.randomUUID();
  assert.equal(acquireSessionLock(race.id, holder, 'continue', 600), true);
  const originalGetClaim = ContinueClaimStore.prototype.getClaim;
  let getCalls = 0;
  let injected = false;
  t.mock.method(ContinueClaimStore.prototype, 'getClaim', function(this: ContinueClaimStore, sessionId: string, parentGenerationId: string) {
    const result = originalGetClaim.call(this, sessionId, parentGenerationId);
    if (sessionId === race.id && parentGenerationId === race.parentGenerationId) {
      getCalls++;
      if (!injected && getCalls === 2) {
        injected = true;
        new ContinueClaimStore(race.db).prepareManualClaim({ sessionId, parentGenerationId });
        releaseSessionLock(race.id, holder);
        return undefined;
      }
    }
    return result;
  });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应重跑'); });
  const res = await continuePOST(continueReq(race.id, race.parentGenerationId));
  const body = await res.json() as Record<string, unknown>;
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.inProgress, true);
  assert.equal(calls, 0);
  assert.equal(race.db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id=?').pluck().get(race.id), 0);

  // A lock that expires while waiting is re-acquired instead of waiting 15s.
  const expired = await makeParent();
  markInterrupted(expired.db, expired.id, expired.parentGenerationId);
  const staleLock = 'continue-stale-' + crypto.randomUUID();
  assert.equal(acquireSessionLock(expired.id, staleLock, 'continue', 2), true);
  let expiredCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { expiredCalls++; return sseAnswer('过期锁后续跑'); });
  const startedAt = Date.now();
  const started = await continuePOST(continueReq(expired.id, expired.parentGenerationId));
  const elapsed = Date.now() - startedAt;
  const startedBody = await started.json() as Record<string, unknown>;
  assert.equal(started.status, 200, JSON.stringify(startedBody));
  assert.ok(elapsed < 10_000, `expected expired lock re-acquisition, waited ${elapsed}ms`);
  await waitCollect(expired.id);
  assert.equal(expiredCalls, 1);
  assert.equal(expired.db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id=?').pluck().get(expired.id), 0);
});

test('#119 approved waiting C survives periodic reconciliation and resumes as original C', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);
  const db = parent.db;
  const claims = new ContinueClaimStore(db);
  const prepared = claims.prepareManualClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId });
  const childId = prepared.claim.child_generation_id!;
  const permissionId = 'perm-approved-wait-' + crypto.randomUUID();
  db.prepare(`INSERT INTO permission_requests
    (id,session_id,sdk_session_id,tool_name,tool_input,status,expires_at)
    VALUES (?,?,?,?,?,'pending',?)`)
    .run(permissionId, parent.id, parent.sdkSessionId, 'Write', '{}', new Date(Date.now() + 30 * 60 * 1000).toISOString());
  const pending = claims.dispatchClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId });
  assert.equal(pending.dispatched, false);
  assert.equal(pending.blockCode, 'PENDING_PERMISSION');
  db.prepare('DELETE FROM session_runtime_locks WHERE session_id=?').run(parent.id);
  db.prepare(`UPDATE sdk_root_leases SET expires_at_ms=? WHERE owner_id IS NOT NULL AND root_session_id IN
    (SELECT root_session_id FROM sdk_session_bindings WHERE app_session_id=?)`).run(Date.now() - 1, parent.id);
  // Wait pending 31s: protected.
  new StreamGenerationStore(db).interruptUncommittedGenerations(Date.now() + 31_000, true);
  const pendingRow = db.prepare('SELECT interrupted_at FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(parent.id, childId) as { interrupted_at: number | null };
  assert.equal(pendingRow.interrupted_at, null);
  // Approve, then wait another 31s: same-process approved waiting-dispatch C protected.
  db.prepare("UPDATE permission_requests SET status='allow', resolved_at=datetime('now') WHERE id=?").run(permissionId);
  new StreamGenerationStore(db).interruptUncommittedGenerations(Date.now() + 62_000, true);
  const approvedRow = db.prepare('SELECT interrupted_at FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(parent.id, childId) as { interrupted_at: number | null };
  assert.equal(approvedRow.interrupted_at, null);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('原C获批继续'); });
  const resumed = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const resumedBody = await resumed.json() as Record<string, unknown>;
  assert.equal(resumed.status, 200, JSON.stringify(resumedBody));
  assert.equal(resumedBody.started, true);
  assert.equal(resumedBody.generationId, childId);
  await waitCollect(parent.id);
  assert.equal(calls, 1);
});

test('#121 preset-synced effective provider config works for repeated normal chats', async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { createFromPreset } = await import('../../lib/provider-service');
  const { replaceProviderPresets, clearProviderCatalogCache } = await import('../../lib/provider-catalog-sync');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const cwd = process.env.ZERONE_DATA_DIR!;
  const preset = (key: string, baseUrl: string, lockedApiKey: string) => ({
    id: 1, key, name: key, description: '', descriptionEn: '', protocol: 'openai' as const,
    authStyle: 'api_key' as const, baseUrl,
    defaultModels: [{ modelId: 'preset-model', displayName: 'Preset Model', contextWindow: 100000 }],
    fields: [], iconKey: 'x', builtin: true, lockedApiKey, createdAt: '', updatedAt: '',
  });
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { fetchCalls++; return sseAnswer('预设同步正常'); });
  const runCase = async (key: string, initial: { baseUrl: string; lockedApiKey: string }, resync: { baseUrl: string; lockedApiKey: string }) => {
    clearProviderCatalogCache();
    replaceProviderPresets([preset(key, initial.baseUrl, initial.lockedApiKey)]);
    const provider = createFromPreset(key);
    const { id } = createSession('preset chat ' + key, 'preset-model', undefined, cwd);
    db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'preset-model', cwd, id);
    replaceProviderPresets([preset(key, resync.baseUrl, resync.lockedApiKey)]);
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await chatPOST(new NextRequest('http://localhost/api/chat', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ session_id: id, content: '预设测试', model: 'preset-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
      }));
      const body = await res.json() as Record<string, unknown>;
      assert.equal(res.status, 200, JSON.stringify(body));
      await waitCollect(id);
    }
  };
  await runCase('preset-address-' + crypto.randomUUID(), { baseUrl: 'http://127.0.0.1:54321/v1', lockedApiKey: '' }, { baseUrl: 'http://127.0.0.1:54322/v1', lockedApiKey: '' });
  await runCase('preset-key-' + crypto.randomUUID(), { baseUrl: 'http://127.0.0.1:54323/v1', lockedApiKey: '' }, { baseUrl: 'http://127.0.0.1:54323/v1', lockedApiKey: 'preset-key-present' });
  await runCase('preset-rotate-' + crypto.randomUUID(), { baseUrl: 'http://127.0.0.1:54324/v1', lockedApiKey: 'preset-key-old' }, { baseUrl: 'http://127.0.0.1:54324/v1', lockedApiKey: 'preset-key-new' });
  assert.equal(fetchCalls, 6);
});

test('#123 appended real user instruction B blocks old A continuation; pure tool result does not', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { appendAppMessage } = await import('../../lib/session-store/app-operations');
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);
  await appendAppMessage(parent.id, 'user', '新的真实指令B');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应续跑旧A'); });
  const blocked = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const blockedBody = await blocked.json() as Record<string, unknown>;
  assert.equal(blocked.status, 409, JSON.stringify(blockedBody));
  assert.equal(blockedBody.code, 'NEWER_USER_INSTRUCTION_MANUAL_REQUIRED');
  assert.equal(calls, 0);
  assert.equal(parent.db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id=?').pluck().get(parent.id), 0);

  const toolCarrier = await makeParent({ messages: [
    { message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'x' } }] } },
    { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }] } },
  ] });
  markInterrupted(toolCarrier.db, toolCarrier.id, toolCarrier.parentGenerationId);
  const toolRes = await continuePOST(continueReq(toolCarrier.id, toolCarrier.parentGenerationId));
  const toolBody = await toolRes.json() as Record<string, unknown>;
  assert.equal(toolRes.status, 200, JSON.stringify(toolBody));
  assert.equal(toolBody.started, true);
  await waitCollect(toolCarrier.id);
  assert.equal(calls, 1);
});

test('#125 unrelated active stream B does not mask unsealed child C manual error', async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);
  const claims = new ContinueClaimStore(parent.db);
  const prepared = claims.prepareManualClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId });
  const childId = prepared.claim.child_generation_id!;
  assert.equal(claims.dispatchClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId }).dispatched, true);
  parent.db.prepare('INSERT INTO sdk_generation_control (app_session_id,generation_id,sealed) VALUES (?,?,0) ON CONFLICT(app_session_id,generation_id) DO UPDATE SET sealed=0')
    .run(parent.id, childId);
  parent.db.prepare('INSERT INTO sdk_generation_producers (app_session_id,generation_id,producer_id,ended) VALUES (?,?,?,1)')
    .run(parent.id, childId, 'dead-producer');
  parent.db.prepare('UPDATE stream_generations SET interrupted_at=?, business_outcome=?, terminal_seq=NULL, commit_token=NULL WHERE session_id=? AND generation_id=?')
    .run(Date.now(), 'interrupted', parent.id, childId);
  parent.db.prepare('DELETE FROM session_runtime_locks WHERE session_id=?').run(parent.id);
  parent.db.prepare(`UPDATE sdk_root_leases SET expires_at_ms=? WHERE owner_id IS NOT NULL AND root_session_id IN
    (SELECT root_session_id FROM sdk_session_bindings WHERE app_session_id=?)`).run(Date.now() - 1, parent.id);
  let calls = 0;
  let releaseB!: () => void;
  const heldB = new Promise<Response>(resolve => { releaseB = () => resolve(sseAnswer('B 完成')); });
  t.mock.method(globalThis, 'fetch', async () => { calls++; return calls === 1 ? heldB : sseAnswer('不应重跑'); });
  const chatB = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: parent.id, content: '无关新任务 B', model: 'test-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
  }));
  assert.equal(chatB.status, 200, await chatB.clone().text());
  const deadline = Date.now() + 3000;
  while (calls === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(calls, 1);
  const duringB = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const duringBody = await duringB.json() as Record<string, unknown>;
  assert.equal(duringB.status, 409, JSON.stringify(duringBody));
  assert.equal(duringBody.code, 'CONTINUE_CHILD_UNSEALED_MANUAL_REQUIRED');
  assert.equal(duringBody.inProgress, false);
  assert.equal(calls, 1, 'retrying A while unrelated B is active must not call model');
  releaseB();
  await waitCollect(parent.id);
  const afterB = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const afterBody = await afterB.json() as Record<string, unknown>;
  assert.equal(afterB.status, 409, JSON.stringify(afterBody));
  assert.equal(afterBody.code, 'CONTINUE_CHILD_UNSEALED_MANUAL_REQUIRED');
  assert.equal(calls, 1);
});

test('#115 stop accepted during ordinary /chat preparation blocks new and existing-session start', async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({ name: 'chat-prep-stop-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://chat-prep-stop.invalid/v1' });
  const cwd = process.env.ZERONE_DATA_DIR!;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('正常回答'); });
  let armedSession: string | null = null;
  const originalBegin = ContinueClaimStore.prototype.beginPreparation;
  t.mock.method(ContinueClaimStore.prototype, 'beginPreparation', function(this: ContinueClaimStore, sessionId: string, parentId: string, preparationId: string) {
    originalBegin.call(this, sessionId, parentId, preparationId);
    if (sessionId === armedSession) {
      armedSession = null;
      // Same durable write performed by /interrupt, committed on the registered
      // preparation before the route reaches tool-context completion/model start.
      new ContinueClaimStore(db).recordUserStopIntent(sessionId);
    }
  });

  const runStopDuringPrep = async (sessionId: string, content: string) => {
    const before = calls;
    armedSession = sessionId;
    const res = await chatPOST(new NextRequest('http://localhost/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId, content, model: 'test-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
    }));
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.equal(body.code, 'CHAT_STOPPED_BEFORE_START');
    assert.equal(body.started, false);
    assert.equal(calls, before, 'stopped chat preparation must not call model or tools');
    assert.equal(db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id=?').pluck().get(sessionId), 0);
  };

  // New session, no previous answer.
  const fresh = createSession('chat prep stop new', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, fresh.id);
  await runStopDuringPrep(fresh.id, '新会话准备期停止');

  // Existing session with a previous completed answer.
  const existing = createSession('chat prep stop existing', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, existing.id);
  const firstChat = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: existing.id, content: '上一轮回答', model: 'test-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
  }));
  assert.equal(firstChat.status, 200);
  await waitCollect(existing.id);
  assert.equal(calls, 1);
  await runStopDuringPrep(existing.id, '已有会话准备期停止');
  assert.equal(calls, 1);
});
