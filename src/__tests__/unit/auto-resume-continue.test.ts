import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { NextRequest } from 'next/server';
import test from 'node:test';
import { createSession, createProvider, closeDb, getDb, StreamGenerationStore } from '../../lib/db';
import { initDb } from '../../lib/db/migrations';
import { ContinueClaimStore } from '../../lib/db/continue-claims';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { getPendingCollect } from '../../lib/pending-collects';
import { getStreamRegistry } from '../../lib/stream-registry';
import { stopMemoryService } from '../../lib/memory/service';
import { getPendingQuestions, registerPendingQuestion, rejectPendingQuestionsForSession } from '../../lib/question-registry';
import {
  projectMissingToolResults,
  TOOL_RESULT_UNKNOWN_PLACEHOLDER,
} from '../../lib/agent-client/tool-result-projection';
import type { NormalizedMessageParam } from '@zerone-agent/agent-sdk';

function sseAnswer(text = '续跑完成'): Response {
  const chunk = {
    id: 'chatcmpl-cont', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
  };
  const end = {
    id: 'chatcmpl-cont', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
  };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(end)}\n\ndata: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function continueRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest('http://localhost/api/chat/continue', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function setupProvider(): Promise<string> {
  getDb().exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({
    name: 'continue-test-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only',
    base_url: 'https://continue-test.invalid/v1',
  });
  return provider.id;
}

async function createParentWithHistory(opts: { toolUse?: { id: string; name: string }; assistantText?: string } = {}) {
  const db = getDb();
  const providerId = await setupProvider();
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('P0 parent', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=? WHERE id=?').run(providerId, 'test-model', id);
  const parentGenerationId = crypto.randomUUID();
  const store = new StreamGenerationStore(db);
  store.registerStreamGeneration(id, parentGenerationId, Date.now(), {
    clientMessageId: 'temp-' + crypto.randomUUID(), content: '原始用户指令',
  }, { originKind: 'interactive' });
  const runtime = await createAppSessionRuntime(id, parentGenerationId);
  const sdkSessionId = runtime.agentOptions.sessionId!;
  const binding = { appSessionId: id, sessionId: sdkSessionId, rootSessionId: sdkSessionId };
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding,
      { role: 'user', content: '原始用户指令' }, true));
    if (opts.toolUse) {
      await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding, {
        role: 'assistant',
        content: [{ type: 'tool_use', id: opts.toolUse!.id, name: opts.toolUse!.name, input: { file_path: '/tmp/p0' } }],
      }, true));
    }
    if (opts.assistantText) {
      await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding, {
        role: 'assistant', content: [{ type: 'text', text: opts.assistantText! }],
      }, true));
    }
  } finally {
    await runtime.close();
  }
  return { id, parentGenerationId, sdkSessionId, db };
}

function markInterruptedUncommitted(db: Database.Database, sessionId: string, generationId: string): void {
  db.prepare(`UPDATE stream_generations SET interrupted_at=?, business_outcome='interrupted', continuable=1
    WHERE session_id=? AND generation_id=?`).run(Date.now(), sessionId, generationId);
}

async function waitForContinuationCollect(sessionId: string): Promise<void> {
  const pending = getPendingCollect(sessionId);
  assert.ok(pending, 'collector promise must be registered synchronously');
  await pending;
}

test.after(async () => {
  getStreamRegistry().dispose();
  await stopMemoryService();
  closeDb();
});

test('P0 continue endpoint: dedup same C, one CAS dispatch, SDK continueQuery without fake user input, and reconciliation', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  const { readAppHistory } = await import('../../lib/session-store/app-history');
  const { id, parentGenerationId, db } = await createParentWithHistory();
  markInterruptedUncommitted(db, id, parentGenerationId);

  const requests: Array<Record<string, unknown>> = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return sseAnswer();
  });

  const [firstRes, secondRes] = await Promise.all([
    POST(continueRequest({ sessionId: id, expectedGenerationId: parentGenerationId, source: 'crash_recovery' })),
    POST(continueRequest({ sessionId: id, expectedGenerationId: parentGenerationId })),
  ]);
  const first = await firstRes.json() as Record<string, unknown>;
  const second = await secondRes.json() as Record<string, unknown>;
  assert.equal(firstRes.status, 200, JSON.stringify(first));
  assert.equal(first.started, true);
  const childId = String(first.generationId);
  assert.equal(secondRes.status, 200, JSON.stringify(second));
  assert.equal(second.generationId, childId);
  assert.equal(second.started, false);

  await waitForContinuationCollect(id);
  assert.equal(requests.length, 1, 'concurrent dual entry must issue exactly one model request');
  assert.equal(db.prepare("SELECT count(*) FROM session_continue_claims WHERE session_id=?").pluck().get(id), 1);
  assert.equal(db.prepare('SELECT reason FROM session_continue_claims WHERE session_id=?').pluck().get(id), 'manual', 'body source cannot forge automatic reason');
  assert.equal(db.prepare("SELECT count(*) FROM stream_generations WHERE session_id=? AND origin_kind='continuation'").pluck().get(id), 1);
  assert.equal(db.prepare("SELECT count(*) FROM session_input_recovery WHERE app_session_id=? AND generation_id=?").pluck().get(id, childId), 0);
  assert.equal(db.prepare("SELECT count(*) FROM session_input_receipts WHERE app_session_id=? AND generation_id=?").pluck().get(id, childId), 0);

  const modelBody = requests[0];
  const wireMessages = modelBody.messages as Array<{ role: string; content: unknown }>;
  const systemText = JSON.stringify(modelBody.system ?? wireMessages.find(m => m.role === 'system')?.content ?? '');
  assert.match(systemText, /owner_prompt_id=/);
  assert.match(systemText, new RegExp(parentGenerationId));
  const userContents = wireMessages.filter(m => m.role === 'user').map(m => JSON.stringify(m.content));
  assert.equal(userContents.filter(c => c.includes('原始用户指令')).length, 1);
  assert.equal(userContents.some(c => c.includes('Internal continuation of interrupted task')), false);
  assert.equal(modelBody.model, 'test-model');

  // Retry after A is no longer the latest generation still returns the same C.
  new StreamGenerationStore(db).registerStreamGeneration(id, 'newer-user-gen', Date.now() + 1000, undefined, { originKind: 'interactive' });
  const retryRes = await POST(continueRequest({ sessionId: id, expectedGenerationId: parentGenerationId }));
  const retry = await retryRes.json() as Record<string, unknown>;
  assert.equal(retryRes.status, 200);
  assert.equal(retry.generationId, childId);
  assert.equal(retry.started, false);
  assert.equal(requests.length, 1);

  // Stream four-state machine and reconciliation remain compatible.
  const streamStore = new StreamGenerationStore(db);
  const persisted = streamStore.readPersistedGeneration(id, childId);
  assert.ok(persisted);
  const row = db.prepare('SELECT state FROM stream_generations WHERE session_id=? AND generation_id=?').get(id, childId) as { state: string };
  assert.equal(row.state, 'persisted-awaiting-reconciliation');
  streamStore.reconcileGeneration(id, childId, persisted.proof.commitToken);
  assert.equal(db.prepare('SELECT state FROM stream_generations WHERE session_id=? AND generation_id=?').pluck().get(id, childId), 'reconciled');

  // Durable history/export contain neither fake user prompts nor reminder text.
  const history = await readAppHistory(db, id, { includeRecoveredInputs: true });
  const serialized = JSON.stringify(history);
  assert.equal(serialized.includes('Internal continuation of interrupted task'), false);
  assert.equal(serialized.includes('owner_prompt_id='), false);
  const fakeUserCount = db.prepare("SELECT count(*) FROM sdk_message_records WHERE json_extract(message_json,'$.role')='user' AND message_json LIKE '%Internal continuation%'")
    .pluck().get();
  assert.equal(fakeUserCount, 0);
  getStreamRegistry().dispose();
});

test('P0 continue endpoint: stale expectedGenerationId rejected and missing expectedGenerationId rejected', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  const { id, parentGenerationId, db } = await createParentWithHistory();
  new StreamGenerationStore(db).registerStreamGeneration(id, 'latest-b', Date.now() + 100, undefined, { originKind: 'interactive' });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer(); });

  const staleRes = await POST(continueRequest({ sessionId: id, expectedGenerationId: parentGenerationId }));
  const stale = await staleRes.json() as { code: string };
  assert.equal(staleRes.status, 409);
  assert.equal(stale.code, 'STALE_EXPECTED_GENERATION');

  const missingRes = await POST(continueRequest({ sessionId: id }));
  assert.equal(missingRes.status, 400);
  assert.equal(calls, 0);
  assert.equal(db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id=?').pluck().get(id), 0);
});

test('P0 stop-first revocation: stop after claim registration before SDK start yields zero model calls', async t => {
  const { POST: interruptPOST } = await import('../../app/api/chat/interrupt/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { id, parentGenerationId, db } = await createParentWithHistory();
  markInterruptedUncommitted(db, id, parentGenerationId);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer(); });

  const claims = new ContinueClaimStore(db);
  const prepared = claims.prepareManualClaim({ sessionId: id, parentGenerationId });
  const childId = prepared.claim.child_generation_id!;
  assert.equal(db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id=?').pluck().get(id), childId);

  // Real interrupt endpoint runs synchronous stop_intent persistence + revocation.
  const stopRes = await interruptPOST(new NextRequest('http://localhost/api/chat/interrupt', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: id }),
  }));
  assert.equal(stopRes.status, 200);
  assert.equal(db.prepare('SELECT stop_intent FROM stream_generations WHERE session_id=? AND generation_id=?').pluck().get(id, childId), 'user_cancel');

  // Neither low-level CAS dispatch nor a fresh HTTP request can start SDK for revoked C.
  assert.equal(claims.dispatchClaim({ sessionId: id, parentGenerationId }).dispatched, false);
  const retryRes = await continuePOST(continueRequest({ sessionId: id, expectedGenerationId: parentGenerationId }));
  assert.equal(retryRes.status, 409);
  assert.equal(calls, 0);
  assert.equal(db.prepare('SELECT count(*) FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=?').pluck().get(id, childId), 0);
});

test('P0 already-answered parent only performs handoff and never calls model or creates child', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  const { id, parentGenerationId, db } = await createParentWithHistory({ assistantText: '已经完整回答' });
  new StreamGenerationStore(db).recordStreamEndEvidence(id, parentGenerationId, 'completed');
  const store = new StreamGenerationStore(db);
  store.markGenerationTerminal(id, parentGenerationId, 5);
  assert.equal(store.readPersistedGeneration(id, parentGenerationId), null);

  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer(); });
  const res = await POST(continueRequest({ sessionId: id, expectedGenerationId: parentGenerationId }));
  const body = await res.json() as { code: string; handedOff: boolean };
  assert.equal(res.status, 409);
  assert.equal(body.code, 'ALREADY_COMPLETED');
  assert.equal(body.handedOff, true);
  assert.equal(calls, 0);
  assert.ok(store.readPersistedGeneration(id, parentGenerationId));
  assert.equal(db.prepare("SELECT count(*) FROM stream_generations WHERE session_id=? AND generation_id<>?").pluck().get(id, parentGenerationId), 0);
});

test('P0 pendingPermission, pendingQuestions and user_cancel reject with zero model calls', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  const { id, parentGenerationId, db } = await createParentWithHistory();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer(); });

  const permId = crypto.randomUUID();
  db.prepare(`INSERT INTO permission_requests (id, session_id, tool_name, tool_input, status, expires_at)
    VALUES (?, ?, 'Bash', '{}', 'pending', ?)`).run(permId, id, new Date(Date.now() + 60_000).toISOString());
  let res = await POST(continueRequest({ sessionId: id, expectedGenerationId: parentGenerationId }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'PENDING_PERMISSION');
  db.prepare("UPDATE permission_requests SET status='aborted' WHERE id=?").run(permId);

  const question = registerPendingQuestion('确认吗？', ['是', '否'], id);
  question.promise.catch(() => {});
  assert.ok(getPendingQuestions(id).length > 0);
  res = await POST(continueRequest({ sessionId: id, expectedGenerationId: parentGenerationId }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'PENDING_QUESTIONS');
  rejectPendingQuestionsForSession(id);

  new ContinueClaimStore(db).recordUserStopIntent(id);
  res = await POST(continueRequest({ sessionId: id, expectedGenerationId: parentGenerationId }));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'PARENT_USER_CANCELLED');
  assert.equal(calls, 0);
  assert.equal(db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id=?').pluck().get(id), 0);
});

test('P0 request projection: missing read-only tool placeholder reaches model packet once and never persists; unknown side-effect blocks', async t => {
  const { POST } = await import('../../app/api/chat/continue/route');
  const { readAppHistory } = await import('../../lib/session-store/app-history');
  const { id, parentGenerationId, db } = await createParentWithHistory({ toolUse: { id: 'tool-read-1', name: 'Read' } });
  markInterruptedUncommitted(db, id, parentGenerationId);
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    requests.push(String(init?.body));
    return sseAnswer('续跑结果');
  });
  const res = await POST(continueRequest({ sessionId: id, expectedGenerationId: parentGenerationId }));
  const responseBody = await res.json() as { generationId?: string; code?: string };
  assert.equal(res.status, 200, JSON.stringify(responseBody));
  const childId = responseBody.generationId;
  await waitForContinuationCollect(id);
  assert.equal(requests.length, 1);
  assert.match(requests[0], new RegExp(TOOL_RESULT_UNKNOWN_PLACEHOLDER));
  assert.match(requests[0], /tool-read-1/);

  // Placeholder is request-only: absent from durable records and exported/history view.
  assert.equal(db.prepare("SELECT count(*) FROM sdk_message_records WHERE message_json LIKE ?").pluck().get('%' + TOOL_RESULT_UNKNOWN_PLACEHOLDER + '%'), 0);
  assert.equal(JSON.stringify(await readAppHistory(db, id, { includeRecoveredInputs: true })).includes(TOOL_RESULT_UNKNOWN_PLACEHOLDER), false);
  assert.ok(childId);

  // Missing externally side-effecting tool (Write) requires manual verification instead of continuing.
  const side = await createParentWithHistory({ toolUse: { id: 'tool-write-1', name: 'Write' } });
  markInterruptedUncommitted(side.db, side.id, side.parentGenerationId);
  const blocked = await POST(continueRequest({ sessionId: side.id, expectedGenerationId: side.parentGenerationId }));
  const blockedBody = await blocked.json() as { code: string; manualVerificationRequired: boolean };
  assert.equal(blocked.status, 409);
  assert.equal(blockedBody.code, 'SIDE_EFFECT_RESULT_UNKNOWN');
  assert.equal(blockedBody.manualVerificationRequired, true);
  assert.equal(requests.length, 1);
});

test('projection pairs duplicate IDs by occurrence, prefers late real results and is non-mutating', () => {
  const input: NormalizedMessageParam[] = [
    {
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 'dup', name: 'Read', input: { n: 1 } },
        { type: 'tool_use', id: 'dup', name: 'Read', input: { n: 2 } },
      ],
    },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'dup', content: '真实结果' }] },
  ];
  const snapshot = structuredClone(input);
  const once = projectMissingToolResults(input);
  assert.equal(once.missing.length, 1);
  assert.equal(once.missing[0].sideEffect, false);
  assert.equal(JSON.stringify(once.messages).split('真实结果').length - 1, 1);
  assert.equal(JSON.stringify(once.messages).split(TOOL_RESULT_UNKNOWN_PLACEHOLDER).length - 1, 1);

  // Late real result for the remaining call eliminates the placeholder on the next request.
  const withLateResult: NormalizedMessageParam[] = [
    ...input,
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'dup', content: '迟到真实结果' }] },
  ];
  const afterLate = projectMissingToolResults(withLateResult);
  assert.equal(afterLate.missing.length, 0);
  assert.deepEqual(input, snapshot, 'input engine history must not be mutated');
});

test('metadata columns keep four-state machine, legacy non-eligibility and no P0 auto-resume side effects', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  initDb(db);
  try {
    db.prepare("INSERT INTO chat_sessions(id) VALUES ('legacy'), ('modern')").run();
    const store = new StreamGenerationStore(db);
    store.registerStreamGeneration('legacy', 'old', 1);
    store.registerStreamGeneration('modern', 'interactive-gen', 2, undefined, { originKind: 'interactive' });
    assert.equal(store.interruptUncommittedGenerations(50), 2);
    assert.equal(db.prepare('SELECT continuable FROM stream_generations WHERE session_id=?').pluck().get('legacy'), 0);
    assert.equal(db.prepare('SELECT continuable FROM stream_generations WHERE session_id=?').pluck().get('modern'), 1);
    assert.equal(db.prepare('SELECT auto_continue_used FROM stream_generations WHERE session_id=?').pluck().get('modern'), 0);
    // State CHECK constraint still rejects non-four-state values.
    assert.throws(() => db.prepare("UPDATE stream_generations SET state='continuing' WHERE session_id='modern'").run(), /CHECK/);
  } finally {
    db.close();
  }
});
