import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { createSession, createProvider, closeDb, getDb, StreamGenerationStore } from '../../lib/db';
import { ContinueClaimStore } from '../../lib/db/continue-claims';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { getPendingCollect } from '../../lib/pending-collects';
import { getStreamRegistry } from '../../lib/stream-registry';
import { stopMemoryService } from '../../lib/memory/service';
import { resolveAgentRuntimeSnapshot } from '../../lib/agent-runtime-snapshot';
import { computeAgentBindingDigest } from '../../lib/continuation-config';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

function sseAnswer(text = '完成'): Response {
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

function anthropicTextSSE(text: string): Response {
  const events: Array<[string, unknown]> = [
    ['message_start', { type: 'message_start', message: { id: 'msg_' + crypto.randomUUID(), type: 'message', role: 'assistant', content: [], model: 'test-model', stop_reason: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return new Response(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n`).join('\n') + '\n', {
    headers: { 'content-type': 'text/event-stream' },
  });
}

function anthropic429(): Response {
  return new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'rate limited' } }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'retry-after-ms': '10' },
  });
}

function chatReq(sessionId: string, content: string, extra: Record<string, unknown> = {}): NextRequest {
  return new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      session_id: sessionId, content, model: 'test-model',
      clientMessageId: 'temp-' + crypto.randomUUID(),
      ...extra,
    }),
  });
}

function continueReq(sessionId: string, parentGenerationId: string): NextRequest {
  return new NextRequest('http://localhost/api/chat/continue', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, expectedGenerationId: parentGenerationId }),
  });
}

function steerReq(sessionId: string, body: Record<string, unknown>): NextRequest {
  return new NextRequest('http://localhost/api/chat/steer', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, ...body }),
  });
}

async function waitCollect(sessionId: string): Promise<void> {
  const pending = getPendingCollect(sessionId);
  if (pending) await pending;
}

async function waitUntil(predicate: () => boolean, message: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(message);
}

function crossProcessInterrupt(sessionId: string): void {
  const code = `(async () => {
    const route = require('./src/app/api/chat/interrupt/route.ts');
    const { NextRequest } = require('next/server');
    const dbMod = require('./src/lib/db/index.ts');
    const res = await route.POST(new NextRequest('http://localhost/api/chat/interrupt', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: ${JSON.stringify(sessionId)} }),
    }));
    const body = await res.json();
    dbMod.closeDb();
    require('node:fs').writeSync(1, '\\nRESULT:' + JSON.stringify(body));
    process.exit(0);
  })().catch(e => { require('node:fs').writeSync(2, String(e && e.stack || e)); process.exit(1); })`;
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.ZERONE_TEST_DATA_DIR_OWNER_PID;
  const result = spawnSync(process.execPath, [
    './node_modules/tsx/dist/cli.mjs', '--import', './src/__tests__/unit/setup.ts', '--eval', code,
  ], { cwd: repoRoot, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr);
  const line = result.stdout.split('\n').find(l => l.startsWith('RESULT:'));
  assert.ok(line, result.stdout);
  assert.equal((JSON.parse(line.slice(7)) as { accepted?: boolean }).accepted, true);
}

async function makeCleanInterruptedParent(opts: { protocol?: 'openai' | 'anthropic'; agentId?: string } = {}) {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = createProvider({
    name: 'e8-' + crypto.randomUUID(),
    protocol: opts.protocol ?? 'openai',
    api_key: 'test-only',
    base_url: 'https://e8.invalid/v1',
  });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('e8 parent', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=?, agent_id=? WHERE id=?')
    .run(provider.id, 'test-model', cwd, opts.agentId ?? '', id);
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
  } finally { await runtime.close(); }
  db.prepare(`UPDATE stream_generations SET interrupted_at=?, business_outcome='interrupted', continuable=1
    WHERE session_id=? AND generation_id=?`).run(Date.now(), id, parentGenerationId);
  return { id, parentGenerationId, providerId: provider.id, db };
}

test.after(async () => {
  getStreamRegistry().dispose();
  await stopMemoryService();
  closeDb();
});

test('#182/#171 per-item steer: Q1 delivery keeps Q2 durable, late Q1 withdrawal cannot clear Q2, new process sees Q2', async () => {
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  const parent = await makeCleanInterruptedParent();
  const activeA = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(parent.id, activeA, Date.now(), {
    clientMessageId: 'temp-' + activeA, content: '在跑的A',
  }, { originKind: 'interactive' });
  db.prepare('UPDATE chat_sessions SET runtime_status=? WHERE id=?').run('running', parent.id);

  assert.equal((await steerPOST(steerReq(parent.id, { itemId: 'Q1' }))).status, 200);
  assert.equal((await steerPOST(steerReq(parent.id, { itemId: 'Q2' }))).status, 200);
  assert.deepEqual(new ContinueClaimStore(db).listPendingSteers(parent.id).map(r => r.item_id), ['Q1', 'Q2']);

  // Q1 delivered into a new generation; Q2 must remain pending and counter stays 1 (not 0).
  const q1Gen = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(parent.id, q1Gen, Date.now(), {
    clientMessageId: 'q1-client', content: 'Q1继续编辑',
  }, { originKind: 'interactive', queueItemId: 'Q1' });
  assert.equal(db.prepare('SELECT pending_steer FROM stream_generations WHERE session_id=? AND generation_id=?')
    .pluck().get(parent.id, q1Gen), 0, 'delivered Q1 is not counted on its own generation');
  assert.equal(db.prepare('SELECT pending_steer FROM stream_generations WHERE session_id=? AND generation_id=?')
    .pluck().get(parent.id, activeA), 1, 'remaining Q2 still counted on A');
  assert.equal((await steerPOST(steerReq(parent.id, { itemId: 'Q1', cancel: true }))).status, 200);
  assert.deepEqual(new ContinueClaimStore(db).listPendingSteers(parent.id).map(r => r.item_id), ['Q2']);

  // Independent process reading the same SQLite DB still sees exactly pending Q2.
  const runChildCode = `(async () => {
    const { getDb } = require('./src/lib/db/index.ts');
    const { ContinueClaimStore } = require('./src/lib/db/continue-claims.ts');
    const rows = new ContinueClaimStore(getDb()).listPendingSteers(${JSON.stringify(parent.id)}).map(r => r.item_id);
    require('node:fs').writeSync(1, '\\nRESULT:' + JSON.stringify(rows));
    process.exit(0);
  })()`;
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.ZERONE_TEST_DATA_DIR_OWNER_PID;
  const child = spawnSync(process.execPath, ['./node_modules/tsx/dist/cli.mjs', '--import', './src/__tests__/unit/setup.ts', '--eval', runChildCode], { cwd: repoRoot, env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(child.status, 0, child.stderr);
  const resultLine = child.stdout.split('\n').find(l => l.startsWith('RESULT:'));
  assert.deepEqual(JSON.parse(resultLine!.slice(7)), ['Q2']);

  // Without itemId, cancelling with multiple pending items refuses rather than clearing the wrong one.
  db.prepare('UPDATE chat_sessions SET runtime_status=? WHERE id=?').run('running', parent.id);
  assert.equal((await steerPOST(steerReq(parent.id, { itemId: 'Q3' }))).status, 200);
  const ambiguousCancel = await steerPOST(steerReq(parent.id, { cancel: true }));
  assert.equal(ambiguousCancel.status, 400);
  assert.deepEqual(new ContinueClaimStore(db).listPendingSteers(parent.id).map(r => r.item_id), ['Q2', 'Q3']);

  // Late A withdrawal of Q2 cannot clear Q3; withdraw Q3 too, then manual continue is not blocked by steer.
  await steerPOST(steerReq(parent.id, { itemId: 'Q2', cancel: true }));
  assert.deepEqual(new ContinueClaimStore(db).listPendingSteers(parent.id).map(r => r.item_id), ['Q3']);
  db.prepare(`UPDATE stream_generations SET interrupted_at=?, state='reconciled', business_outcome='interrupted', continuable=1 WHERE session_id=? AND generation_id IN (?, ?)`)
    .run(Date.now(), parent.id, activeA, q1Gen);
  db.prepare(`UPDATE stream_session_revisions SET active_generation_id=? WHERE session_id=?`).run(parent.parentGenerationId, parent.id);
  db.prepare('UPDATE chat_sessions SET runtime_status=? WHERE id=?').run('idle', parent.id);
  const blockedByQ3 = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  assert.equal(blockedByQ3.status, 409, await blockedByQ3.text());
  await steerPOST(steerReq(parent.id, { itemId: 'Q3', cancel: true }));
  assert.equal(new ContinueClaimStore(db).listPendingSteers(parent.id).length, 0);
});

test('#182 preparation-window steer binds to G at registration and survives until its own item is delivered', () => {
  const db = getDb();
  const parent = awaitParentSync(db);
  assert.ok(parent);
  const claims = new ContinueClaimStore(db);
  // Steer accepted while session is running but no new generation row exists yet -> generation_id NULL.
  assert.equal(claims.acceptPendingSteer(parent.id, 'prep-Q2', null), true);
  const q2BoundGeneration = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(parent.id, q2BoundGeneration, Date.now(), {
    clientMessageId: 'prep-g', content: 'G内容',
  }, { originKind: 'interactive' });
  assert.equal(claims.listPendingSteers(parent.id).find(r => r.item_id === 'prep-Q2')?.generation_id, q2BoundGeneration);
  assert.equal(claims.hasPendingSteer(parent.id), true);
  // Delivering prep-Q2 clears it; late withdrawal of already-delivered prep-Q2 cannot clear any new sibling item.
  const sibling = 'sibling-Q3';
  claims.acceptPendingSteer(parent.id, sibling, q2BoundGeneration);
  new StreamGenerationStore(db).registerStreamGeneration(parent.id, crypto.randomUUID(), Date.now(), {
    clientMessageId: 'prep-deliver-q2', content: 'Q2正文',
  }, { originKind: 'interactive', queueItemId: 'prep-Q2' });
  claims.withdrawPendingSteer(parent.id, 'prep-Q2');
  assert.deepEqual(claims.listPendingSteers(parent.id).map(r => r.item_id), [sibling]);
});

function awaitParentSync(db: ReturnType<typeof getDb>): { id: string } {
  const { id } = createSession('prep parent', 'test-model', undefined, process.env.ZERONE_DATA_DIR!);
  const gen = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(id, gen, Date.now(), {
    clientMessageId: 'prep-base', content: 'base',
  }, { originKind: 'interactive' });
  return { id };
}

test('#191/#195 failed exact-delivery clear returns 500 with zero memory stream/late write; resend changes file exactly once', async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: steerPOST } = await import('../../app/api/chat/steer/route');
  const db = getDb();
  const cwd = process.env.ZERONE_DATA_DIR!;
  const targetFile = path.join(cwd, `e8-steer-${crypto.randomUUID()}.txt`);
  fs.writeFileSync(targetFile, 'BASE');
  const provider = createProvider({ name: 'e8-deliver', protocol: 'openai', api_key: 'test-only', base_url: 'https://e8-deliver.invalid/v1' });
  const { id } = createSession('e8 deliver', 'test-model', undefined, cwd);
  db.prepare("UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=?, permission_profile='default', runtime_status='running' WHERE id=?")
    .run(provider.id, 'test-model', cwd, id);
  const genA = crypto.randomUUID();
  new StreamGenerationStore(db).registerStreamGeneration(id, genA, Date.now(), {
    clientMessageId: 'temp-' + crypto.randomUUID(), content: '原始A',
  }, { originKind: 'interactive' });

  const steerRes = await steerPOST(steerReq(id, { itemId: 'queue-Q' }));
  assert.equal(steerRes.status, 200);
  assert.equal((await steerRes.json() as { pending: boolean }).pending, true);

  db.prepare('UPDATE stream_generations SET interrupted_at=?, business_outcome=?, continuable=1 WHERE session_id=? AND generation_id=?')
    .run(Date.now(), 'interrupted', id, genA);
  db.prepare('UPDATE chat_sessions SET runtime_status=? WHERE id=?').run('idle', id);
  db.exec(`CREATE TRIGGER e8_fail_steer_clear BEFORE UPDATE ON stream_generations
    WHEN OLD.pending_steer > 0 AND NEW.pending_steer = 0
    BEGIN SELECT RAISE(ABORT, 'reject steer clear'); END`);
  t.after(() => { try { db.exec('DROP TRIGGER IF EXISTS e8_fail_steer_clear'); } catch { /* best effort */ } });

  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    modelCalls++;
    return sseToolCall('Edit', { file_path: targetFile, old_string: 'BASE', new_string: 'BASEX' });
  });

  const failed = await chatPOST(chatReq(id, '继续编辑，先别改文件', { queueItemId: 'queue-Q' }));
  assert.equal(failed.status, 500, await failed.text());
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(modelCalls, 0, 'zero model calls after failed registration transaction');
  assert.equal(fs.readFileSync(targetFile, 'utf8'), 'BASE', 'zero late writes after 500');
  assert.equal(db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id=?').pluck().get(id), 0);
  assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id=?').pluck().get(id), 'idle');
  assert.equal(getPendingCollect(id), undefined, 'no collector for failed registration');
  assert.notEqual(getStreamRegistry().getSnapshot(id)?.phase, 'active', 'no active memory stream');
  assert.equal(db.prepare('SELECT count(*) FROM stream_generations WHERE session_id=? AND commit_token IS NOT NULL').pluck().get(id), 0, 'first attempt has no handoff credential');

  db.exec('DROP TRIGGER IF EXISTS e8_fail_steer_clear');
  t.mock.restoreAll();
  let phase = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    phase++;
    if (phase === 1) return sseToolCall('Edit', { file_path: targetFile, old_string: 'BASE', new_string: 'BASEX' });
    return sseAnswer('已完成');
  });
  const resent = await chatPOST(chatReq(id, '继续编辑，先别改文件', { queueItemId: 'queue-Q' }));
  assert.equal(resent.status, 200, await resent.text());
  await waitCollect(id);
  assert.equal(fs.readFileSync(targetFile, 'utf8'), 'BASEX', 'resend edits exactly once (not XX)');
});

test('#185 rejectClaimIfCurrent only rejects the exact claimed owner/child snapshot and never clobbers dispatched/completed C', () => {
  const db = getDb();
  const session = createSession('e8 cas', 'test-model', undefined, process.env.ZERONE_DATA_DIR!).id;
  const parent = crypto.randomUUID();
  const child = crypto.randomUUID();
  const now = Date.now();
  new StreamGenerationStore(db).registerStreamGeneration(session, parent, now, {
    clientMessageId: 'cas-parent-input', content: 'A',
  }, { originKind: 'interactive' });
  db.prepare(`INSERT INTO stream_generations(session_id, generation_id, state, started_at, origin_kind, business_outcome, continuable)
    VALUES (?, ?, 'running', ?, 'continuation', 'running', 0)`).run(session, child, now);
  const owner = 'process:999999:dead-owner';
  db.prepare(`INSERT INTO session_continue_claims(session_id, parent_generation_id, chain_id, owner_prompt_id, reason, armed_at, expires_at, status, child_generation_id, updated_at, owner)
    VALUES (?, ?, ?, ?, 'manual', ?, ?, 'claimed', ?, ?, ?)`)
    .run(session, parent, crypto.randomUUID(), crypto.randomUUID(), now, now + 60_000, child, now, owner);

  const claims = new ContinueClaimStore(db);
  const row = claims.getClaim(session, parent)!;
  // Simulate dispatcher CAS claimed -> dispatched (and later completed).
  db.prepare("UPDATE session_continue_claims SET status='dispatched', updated_at=? WHERE session_id=? AND parent_generation_id=?")
    .run(now + 1, session, parent);
  const casResult = claims.rejectClaimIfCurrent(session, parent, { owner: row.owner ?? null, childGenerationId: child }, 'child_interrupted');
  assert.equal(casResult.rejected, false);
  assert.equal(claims.getClaim(session, parent)!.status, 'dispatched');
  assert.notEqual(db.prepare('SELECT state FROM stream_generations WHERE session_id=? AND generation_id=?').pluck().get(session, child), 'reconciled');

  db.prepare("UPDATE session_continue_claims SET status='completed' WHERE session_id=? AND parent_generation_id=?").run(session, parent);
  assert.equal(claims.rejectClaimIfCurrent(session, parent, { owner: row.owner ?? null, childGenerationId: child }, 'child_interrupted').rejected, false);
  assert.equal(claims.getClaim(session, parent)!.status, 'completed');

  // Unstarted still-claimed stale owner CAN be rejected, and unstarted child is finalized once.
  db.prepare("UPDATE session_continue_claims SET status='claimed' WHERE session_id=? AND parent_generation_id=?").run(session, parent);
  assert.equal(claims.rejectClaimIfCurrent(session, parent, { owner, childGenerationId: child }, 'child_interrupted').rejected, true);
  assert.equal(db.prepare('SELECT state FROM stream_generations WHERE session_id=? AND generation_id=?').pluck().get(session, child), 'reconciled');
});

test('#187 post-first-packet archive and baseURL drift block late Edit and preserve committed handoff records', async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { PATCH: patchSession } = await import('../../app/api/chat/sessions/[id]/route');
  const db = getDb();

  const runScenario = async (mode: 'control' | 'archive' | 'base_url') => {
    const cwd = process.env.ZERONE_DATA_DIR!;
    const targetFile = path.join(cwd, `e8-pt-${mode}-${crypto.randomUUID()}.txt`);
    fs.writeFileSync(targetFile, 'ORIGINAL');
    const parent = await makeCleanInterruptedParent();
    let calls = 0;
    let firstFetchStarted = false;
    let releaseTool!: () => void;
    const gate = new Promise<void>(resolve => { releaseTool = resolve; });
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      if (calls === 1) {
        firstFetchStarted = true;
        if (mode !== 'control') await gate;
        return sseToolCall('Edit', { file_path: targetFile, old_string: 'ORIGINAL', new_string: 'SHOULD_NOT_EXIST' });
      }
      return sseAnswer('C完成答复');
    });

    const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
    assert.equal(res.status, 200, await res.text());
    await waitUntil(() => firstFetchStarted, 'C first model request not started');
    if (mode === 'archive') {
      const patch = await patchSession(new NextRequest(`http://localhost/api/chat/sessions/${parent.id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'archived' }),
      }), { params: Promise.resolve({ id: parent.id }) });
      assert.equal(patch.status, 200);
    } else if (mode === 'base_url') {
      db.prepare('UPDATE api_providers SET base_url=? WHERE id=?').run('https://drifted-endpoint.invalid/v1', parent.providerId);
    }
    if (mode !== 'control') assert.equal(fs.readFileSync(targetFile, 'utf8'), 'ORIGINAL');
    releaseTool();
    await waitUntil(() => {
      const terminal = db.prepare(`SELECT count(*) FROM stream_generations
        WHERE session_id=? AND origin_kind='continuation' AND terminal_seq IS NOT NULL`).pluck().get(parent.id) as number;
      const locks = db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id=?').pluck().get(parent.id) as number;
      return terminal > 0 && locks === 0 && !getPendingCollect(parent.id);
    }, `${mode}: continuation terminal settlement`);
    // Give async settlement a moment if pendingCollect already cleared after settle (it clears after).
    const child = db.prepare(`SELECT generation_id, commit_token, business_outcome FROM stream_generations
      WHERE session_id=? AND origin_kind='continuation' ORDER BY started_at DESC LIMIT 1`).get(parent.id) as
      { generation_id: string; commit_token: string | null; business_outcome: string | null };
    const records = db.prepare('SELECT count(*) FROM sdk_generation_records WHERE app_session_id=? AND generation_id=?')
      .pluck().get(parent.id, child.generation_id) as number;
    assert.equal(fs.readFileSync(targetFile, 'utf8'), mode === 'control' ? 'SHOULD_NOT_EXIST' : 'ORIGINAL', `${mode}: tool write outcome`);
    if (mode === 'control') {
      assert.ok(child.commit_token, 'control hands off commit_token');
      assert.equal(records, 3, `control expected 3 records, got ${records}`);
      assert.equal(calls, 2, 'control runs model tool round then final answer');
    } else {
      assert.ok(child.commit_token, `${mode}: refused C with committed ops must retain commit_token`);
      assert.ok(records >= 2, `${mode}: committed assistant + tool_result records handed off (got ${records})`);
      const hasToolResult = db.prepare(`SELECT 1 FROM sdk_generation_records gr JOIN sdk_message_records mr ON mr.record_id=gr.record_id
        WHERE gr.app_session_id=? AND gr.generation_id=? AND mr.message_json LIKE '%tool_result%' LIMIT 1`).get(parent.id, child.generation_id);
      assert.ok(hasToolResult, `${mode}: tool_result remains in handed-off context`);
      assert.notEqual(db.prepare('SELECT status FROM session_continue_claims WHERE child_generation_id=?').pluck().get(child.generation_id), 'rejected', `${mode}: claim not rewritten rejected`);
      assert.equal(calls, 1, `${mode}: no next model request after pre-tool refusal`);
    }
    t.mock.restoreAll();
    return child;
  };

  await runScenario('control');
  await runScenario('archive');
  await runScenario('base_url');
});

test('#189 Anthropic internal 429 retry checks persisted cross-process stop before retrying; delayed/stopped/unstopped controls', async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  const cwd = process.env.ZERONE_DATA_DIR!;
  const makeSession = () => {
    const provider = createProvider({ name: 'e8-ant-' + crypto.randomUUID(), protocol: 'anthropic', api_key: 'test-only', base_url: 'https://e8-anthropic.invalid/v1' });
    const { id } = createSession('e8 anthropic', 'test-model', undefined, cwd);
    db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, id);
    return id;
  };

  const runNewG = async (delayMs: number, stop: boolean) => {
    const id = makeSession();
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (input: unknown) => {
      void input;
      calls++;
      if (calls === 1) {
        if (stop) crossProcessInterrupt(id);
        if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
        return anthropic429();
      }
      return anthropicTextSSE('续调成功');
    });
    const res = await chatPOST(chatReq(id, 'Anthropic 429 测试'));
    if (res.status === 200) await waitCollect(id);
    else await res.text();
    t.mock.restoreAll();
    return { calls, status: res.status, id };
  };

  assert.equal((await runNewG(0, true)).calls, 1, 'new G: stopped during first 429 must not send retry');
  assert.equal((await runNewG(350, true)).calls, 1, 'new G delayed 350ms 429 after stop sends once');
  assert.equal((await runNewG(0, false)).calls, 2, 'unstopped control retries 429 and succeeds');

  // Prior-answer ordinary G: turn 1 succeeds, turn 2 stops during first 429 -> only 1 call in turn 2.
  const priorId = makeSession();
  t.mock.method(globalThis, 'fetch', async () => anthropicTextSSE('上一轮回答'));
  const priorRes = await chatPOST(chatReq(priorId, '第一轮'));
  assert.equal(priorRes.status, 200, await priorRes.text());
  await waitCollect(priorId);
  t.mock.restoreAll();

  let priorTurnCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    priorTurnCalls++;
    if (priorTurnCalls === 1) {
      crossProcessInterrupt(priorId);
      return anthropic429();
    }
    return anthropicTextSSE('不应发出的重试');
  });
  const priorRetry = await chatPOST(chatReq(priorId, '第二轮'));
  if (priorRetry.status === 200) await waitCollect(priorId);
  else await priorRetry.text();
  t.mock.restoreAll();
  assert.equal(priorTurnCalls, 1, 'prior-answer G stopped during 429 sends only 1 request');

  // Continuation C: first C request receives 429 after cross-process stop -> no retry.
  const parent = await makeCleanInterruptedParent({ protocol: 'anthropic' });
  let cCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    cCalls++;
    if (cCalls === 1) {
      crossProcessInterrupt(parent.id);
      return anthropic429();
    }
    return anthropicTextSSE('C重试原文');
  });
  const cRes = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  if (cRes.status === 200) await waitCollect(parent.id);
  else await cRes.text();
  t.mock.restoreAll();
  assert.equal(cCalls, 1, 'continuation C stopped during first 429 must not send internal retry');
});

test('#183/#193 runtime config + digest share one snapshot; helper skill toggles/default removals and main changes change digest, unreferenced expert does not', async () => {
  const db = getDb();
  const { saveAgentConfigs, setAgentSkillEnabled } = await import('../../lib/db');
  const mainId = 'expert-e8-' + crypto.randomUUID().slice(0, 8);
  const helperId = 'helper-e8-' + crypto.randomUUID().slice(0, 8);
  const otherId = 'other-e8-' + crypto.randomUUID().slice(0, 8);
  const mainCfg = { description: { en: 'main' }, systemPrompt: '主提示', allowedTools: ['Read', 'Task'], permissionMode: 'default' };
  const helperCfg = { description: { en: 'helper' }, systemPrompt: '助手提示', allowedTools: ['Read'], defaultSkills: ['expert-skill-pkg'] };
  saveAgentConfigs([
    { id: mainId, config: mainCfg, subagents: [helperId] },
    { id: helperId, config: helperCfg },
    { id: otherId, config: { ...helperCfg, systemPrompt: '未引用' } },
  ]);

  const snapshot = resolveAgentRuntimeSnapshot(db, mainId);
  assert.equal(snapshot.runtimeConfig?.systemPrompt, '主提示');
  assert.equal(snapshot.bindingSnapshot?.digest, computeAgentBindingDigest(db, mainId), 'runtime snapshot digest equals fresh capture');
  const baseline = snapshot.bindingSnapshot!.digest;

  setAgentSkillEnabled(helperId, 'expert-skill-pkg', false);
  const offDigest = computeAgentBindingDigest(db, mainId);
  assert.notEqual(offDigest, baseline, 'helper skill disable must change parent digest');
  setAgentSkillEnabled(helperId, 'expert-skill-pkg', true);
  assert.notEqual(computeAgentBindingDigest(db, mainId), baseline, 'explicit helper enable preference row also represented');
  db.prepare('DELETE FROM agent_skills WHERE agent_id=? AND skill_name=?').run(helperId, 'expert-skill-pkg');
  assert.equal(computeAgentBindingDigest(db, mainId), baseline);

  saveAgentConfigs([{ id: helperId, config: { ...helperCfg, defaultSkills: [] } }]);
  assert.notEqual(computeAgentBindingDigest(db, mainId), baseline, 'removing helper defaultSkills changes digest');
  saveAgentConfigs([{ id: helperId, config: helperCfg }]);
  assert.equal(computeAgentBindingDigest(db, mainId), baseline);

  setAgentSkillEnabled(otherId, 'unrelated-skill', false);
  saveAgentConfigs([{ id: otherId, config: { ...helperCfg, systemPrompt: '未引用已改' } }]);
  assert.equal(computeAgentBindingDigest(db, mainId), baseline, 'unreferenced expert changes still excluded');

  // Mutating main prompt after snapshot does not retroactively alter frozen runtimeConfig.
  saveAgentConfigs([{ id: mainId, config: { ...mainCfg, systemPrompt: '新主提示' } }]);
  assert.equal(snapshot.runtimeConfig?.systemPrompt, '主提示', 'frozen runtime config remains the exact initial snapshot');
  assert.notEqual(computeAgentBindingDigest(db, mainId), baseline);
});
