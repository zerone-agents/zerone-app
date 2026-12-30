import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import {
  createSession, createProvider, closeDb, getDb,
  StreamGenerationStore, ContinueClaimStore,
} from '../../lib/db';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { resetStaleRuntimeState, releaseSessionLock } from '../../lib/db/locks';
import { resetShutdownGateForTests } from '../../lib/shutdown-gate';

test.beforeEach(() => resetShutdownGateForTests());
test.afterEach(() => resetShutdownGateForTests());
import { getPendingCollect } from '../../lib/pending-collects';
import { getStreamRegistry } from '../../lib/stream-registry';
import { stopMemoryService, getMemoryService } from '../../lib/memory/service';
import type { NormalizedMessageParam } from '@zerone-agent/agent-sdk';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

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

function chatReq(sessionId: string, content: string): NextRequest {
  return new NextRequest('http://localhost/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session_id: sessionId, content, model: 'test-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
  });
}

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  // Keep the inherited ZERONE_DATA_DIR instead of installing a child-private one.
  delete env.ZERONE_TEST_DATA_DIR_OWNER_PID;
  return env;
}

function runChild(code: string, timeout = 30_000): string {
  const result = spawnSync(process.execPath, [
    './node_modules/tsx/dist/cli.mjs', '--import', './src/__tests__/unit/setup.ts',
    '--eval', code,
  ], { cwd: repoRoot, env: childEnv(), encoding: 'utf8', timeout });
  assert.equal(result.error, undefined, result.stderr);
  assert.equal(result.status, 0, `child failed:\n${result.stderr}\n${result.stdout}`);
  return result.stdout;
}

function runCrossProcessInterrupt(sessionId: string): void {
  const out = runChild(`
    (async () => {
      const route = require('./src/app/api/chat/interrupt/route.ts');
      const { NextRequest } = require('next/server');
      const dbMod = require('./src/lib/db/index.ts');
      const res = await route.POST(new NextRequest('http://localhost/api/chat/interrupt', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: ${JSON.stringify(sessionId)} }),
      }));
      dbMod.closeDb();
      require('node:fs').writeSync(1, String(res.status));
      process.exit(0);
    })().catch(err => { require('node:fs').writeSync(2, String(err && err.stack || err)); process.exit(1); });
  `);
  assert.equal(out.trim(), '200', `cross-process interrupt expected 200, got ${out}`);
}

async function waitForStreamingContent(sessionId: string, expected: string): Promise<void> {
  await waitUntil(() => getStreamRegistry().getSnapshot(sessionId)?.streamingContent.includes(expected) === true,
    `streaming content never arrived: ${expected}`);
}

async function waitUntil(predicate: () => boolean, message: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(message);
}

async function waitCollect(sessionId: string): Promise<void> {
  const pending = getPendingCollect(sessionId);
  if (pending) await pending;
}

function halfSseResponse(text: string, signal?: AbortSignal | null): Response {
  const encoder = new TextEncoder();
  const chunk = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'test-model',
    choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] };
  let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      bodyController = controller;
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
    },
  });
  signal?.addEventListener('abort', () => { try { bodyController?.close(); } catch { /* closed */ } }, { once: true });
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

async function makeParent(opts: {
  messages?: Array<{ message: NormalizedMessageParam; contextAppend?: boolean }>;
  providerId?: string;
} = {}) {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = opts.providerId ? { id: opts.providerId } : createProvider({
    name: 'fifth-provider-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only',
    base_url: 'https://fifth-test.invalid/v1',
  });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('Fifth parent', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, id);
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
      await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding, item.message, item.contextAppend ?? true));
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

function setShutdownToken(t: { after: (fn: () => void) => void }, token: string): void {
  const prev = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  process.env.ZERONE_CRON_SHUTDOWN_TOKEN = token;
  t.after(() => {
    if (prev === undefined) delete process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
    else process.env.ZERONE_CRON_SHUTDOWN_TOKEN = prev;
  });
}

async function installEvidenceTrigger(sessionId: string, onlyGenerationId?: string): Promise<() => void> {
  const db = getDb();
  const trig = 'fail_ev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  const when = onlyGenerationId ? ` WHEN new.generation_id='${onlyGenerationId}'` : '';
  db.exec(`CREATE TEMP TRIGGER ${trig} BEFORE UPDATE OF stream_end_evidence ON stream_generations${when}
    BEGIN SELECT RAISE(ABORT,'injected stream_end_evidence failure'); END;`);
  void sessionId;
  return () => { db.exec(`DROP TRIGGER IF EXISTS ${trig}`); };
}

test.after(async () => {
  getStreamRegistry().dispose();
  await stopMemoryService();
  closeDb();
});

// ── #144 positive & #131 negative (real /chat origin) ───────────────────────

test('#144 real /chat pre-first-packet shutdown + evidence-write failure resumes manually once on same C', { timeout: 90_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: shutdownPOST } = await import('../../app/api/chat/shutdown/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  // Custom catalog-less provider also proves catalog-less custom services are not rejected.
  const provider = createProvider({ name: 'pos144-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://pos144.invalid/v1' });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('pos144', 'test-model', undefined, cwd);
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, id);
  setShutdownToken(t, 'pos144-token');

  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    modelCalls++;
    if (modelCalls === 1) {
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        if (init?.signal?.aborted) onAbort();
        else init?.signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    return sseAnswer('人工续跑后的完整答复');
  });

  const chat = await chatPOST(chatReq(id, '首包前关停并保留手工续跑'));
  assert.equal(chat.status, 200, await chat.clone().text());
  await waitUntil(() => modelCalls === 1, 'A first model request not in flight');
  const parentGenerationId = db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1')
    .pluck().get(id) as string;

  const dropTrigger = await installEvidenceTrigger(id, parentGenerationId);
  try {
    const shutdown = await shutdownPOST(new Request('http://localhost/api/chat/shutdown', {
      method: 'POST', headers: { authorization: 'Bearer pos144-token' },
    }));
    assert.equal(shutdown.status, 200, await shutdown.clone().text());
    await waitCollect(id);
    resetShutdownGateForTests(); // simulate restarted process after shutdown drain
  } finally {
    dropTrigger();
  }

  const before = db.prepare('SELECT stream_end_evidence, terminal_seq, stop_intent FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(id, parentGenerationId) as { stream_end_evidence: string | null; terminal_seq: number | null; stop_intent: string };
  assert.equal(before.stream_end_evidence, null, 'A evidence must never be written at this fault point');
  assert.equal(before.terminal_seq, null);
  assert.notEqual(before.stop_intent, 'user_cancel');
  assert.equal(db.prepare("SELECT count(*) FROM sdk_message_records m JOIN sdk_generation_records g ON g.record_id=m.record_id WHERE g.app_session_id=? AND g.generation_id=? AND m.kind='message' AND json_extract(m.message_json,'$.role')='assistant'")
    .pluck().get(id, parentGenerationId), 0, 'zero assistant answer');
  // Original input receipt is still present without touching the DB directly.
  assert.equal(db.prepare('SELECT count(*) FROM session_input_receipts WHERE app_session_id=? AND generation_id=?')
    .pluck().get(id, parentGenerationId), 1);

  resetStaleRuntimeState();

  const first = await continuePOST(continueReq(id, parentGenerationId));
  const firstBody = await first.json() as Record<string, unknown>;
  assert.equal(first.status, 200, JSON.stringify(firstBody));
  assert.equal(firstBody.started, true);
  const childId = String(firstBody.generationId);
  await waitCollect(id);

  const childRow = db.prepare('SELECT business_outcome, commit_token, stream_end_evidence FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(id, childId) as { business_outcome: string; commit_token: string | null; stream_end_evidence: string | null };
  assert.equal(childRow.business_outcome, 'completed', JSON.stringify(childRow));
  assert.ok(childRow.commit_token);
  assert.equal(childRow.stream_end_evidence, 'completed');
  assert.equal(modelCalls, 2, 'A attempted once + C dispatched once');

  const retry = await continuePOST(continueReq(id, parentGenerationId));
  const retryBody = await retry.json() as Record<string, unknown>;
  assert.equal(retry.status, 200, JSON.stringify(retryBody));
  assert.equal(retryBody.generationId, childId, 'retry must return the same C');
  assert.notEqual(retryBody.started, true, 'retry must never re-dispatch C');
  assert.equal(modelCalls, 2, 'retry causes zero additional model calls');
});

test('#131 half-answer A and C with NULL end evidence (column failure / pre-write exit, prior tool round) route to manual', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: shutdownPOST } = await import('../../app/api/chat/shutdown/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  setShutdownToken(t, 'neg131-token');
  const halfText = '完全相同的半句正文';
  const tmpDir = process.env.ZERONE_DATA_DIR!;
  const filePath = path.join(tmpDir, 'neg131-probe-' + crypto.randomUUID() + '.txt');
  fs.writeFileSync(filePath, 'ok');
  t.after(() => { try { fs.unlinkSync(filePath); } catch { /* gone */ } });

  // A: successful tool round then half answer, evidence-only column write rejected during shutdown.
  {
    db.exec("UPDATE sdk_store_control SET cutover_state='active'");
    const provider = createProvider({ name: 'neg131-a-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://neg131a.invalid/v1' });
    const cwd = process.env.ZERONE_DATA_DIR!;
    const { id } = createSession('neg131-a', 'test-model', undefined, cwd);
    db.prepare("UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=?, permission_profile='full_access' WHERE id=?").run(provider.id, 'test-model', cwd, id);
    let fetchCalls = 0;
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
      fetchCalls++;
      if (fetchCalls === 1) return sseToolCall('Read', { file_path: filePath });
      return halfSseResponse(halfText, init?.signal);
    });
    const chat = await chatPOST(chatReq(id, '先读工具再答半句'));
    assert.equal(chat.status, 200, await chat.clone().text());
    await waitForStreamingContent(id, halfText);
    const parentGenerationId = db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1')
      .pluck().get(id) as string;
    const dropTrigger = await installEvidenceTrigger(id);
    try {
      const shutdown = await shutdownPOST(new Request('http://localhost/api/chat/shutdown', {
        method: 'POST', headers: { authorization: 'Bearer neg131-token' },
      }));
      assert.equal(shutdown.status, 200);
      await waitCollect(id);
      resetShutdownGateForTests(); // simulate restarted process after shutdown drain
    } finally {
      dropTrigger();
    }
    const row = db.prepare('SELECT stream_end_evidence, business_outcome FROM stream_generations WHERE session_id=? AND generation_id=?')
      .get(id, parentGenerationId) as { stream_end_evidence: string | null; business_outcome: string };
    assert.equal(row.stream_end_evidence, null);
    assert.notEqual(row.business_outcome, 'completed');
    resetStaleRuntimeState();

    const cont = await continuePOST(continueReq(id, parentGenerationId));
    const body = await cont.json() as Record<string, unknown>;
    assert.equal(cont.status, 409, JSON.stringify(body));
    assert.equal(body.code, 'PARENT_INCOMPLETE_MANUAL_REQUIRED', JSON.stringify(body));
    assert.notEqual(body.handedOff, true);
    assert.equal(fetchCalls, 2, 'tool round + half answer only; continue never replays model');

    db.prepare("UPDATE stream_generations SET business_outcome='completed' WHERE session_id=? AND generation_id=?")
      .run(id, parentGenerationId);
    const contAgain = await continuePOST(continueReq(id, parentGenerationId));
    assert.notEqual((await contAgain.json() as Record<string, unknown>).code, 'ALREADY_COMPLETED');
    assert.equal(fetchCalls, 2);
  }

  // C: child produces half text, fails before first evidence write, retry A stays manual and never completes C.
  {
    const parent = await makeParent();
    markInterrupted(parent.db, parent.id, parent.parentGenerationId);
    let cCalls = 0;
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
      cCalls++;
      return halfSseResponse(halfText, init?.signal);
    });
    const origRecord = StreamGenerationStore.prototype.recordStreamEndEvidence;
    t.mock.method(StreamGenerationStore.prototype, 'recordStreamEndEvidence', function (
      this: StreamGenerationStore, sid: string, gid: string, evidence: 'completed' | 'failed' | 'interrupted',
    ) {
      if (sid === parent.id) {
        // Fault before evidence reaches SQLite for this continuation child.
        throw new Error('simulated failure before first recordStreamEndEvidence');
      }
      return origRecord.call(this, sid, gid, evidence);
    });
    const start = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
    assert.equal(start.status, 200, await start.clone().text());
    await waitForStreamingContent(parent.id, halfText);
    getStreamRegistry().interrupt(parent.id);
    await waitCollect(parent.id);
    const claim = new ContinueClaimStore(parent.db).getClaim(parent.id, parent.parentGenerationId)!;
    const childId = claim.child_generation_id!;
    assert.equal(parent.db.prepare('SELECT stream_end_evidence FROM stream_generations WHERE session_id=? AND generation_id=?')
      .pluck().get(parent.id, childId), null);

    const retry = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
    const retryBody = await retry.json() as Record<string, unknown>;
    assert.equal(retry.status, 409, JSON.stringify(retryBody));
    assert.notEqual(retryBody.code, 'ALREADY_COMPLETED');
    assert.notEqual(retryBody.handedOff, true);
    const childAfter = parent.db.prepare('SELECT business_outcome FROM stream_generations WHERE session_id=? AND generation_id=?')
      .get(parent.id, childId) as { business_outcome: string };
    assert.notEqual(childAfter.business_outcome, 'completed');
    assert.equal(cCalls, 1, 'retrying A must not replay C or launch a new child');
  }
});

// ── #133 / #135 ─────────────────────────────────────────────────────────────

test('#133 #135 ordinary /chat cross-process stop before registration and after registration before stream factory', { timeout: 240_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const cwd = process.env.ZERONE_DATA_DIR!;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop133-'));
  t.after(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  const scenarios = [
    { label: 'Write pre new', tool: 'Write', phase: 'pre', existing: false },
    { label: 'Edit pre existing', tool: 'Edit', phase: 'pre', existing: true },
    { label: 'Write post new', tool: 'Write', phase: 'post', existing: false },
    { label: 'Edit post existing', tool: 'Edit', phase: 'post', existing: true },
  ];

  for (const sc of scenarios) {
    const provider = createProvider({ name: 'stop133-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://stop133.invalid/v1' });
    const targetFile = path.join(tmpDir, crypto.randomUUID() + '.txt');
    if (sc.existing) fs.writeFileSync(targetFile, 'ORIGINAL_CONTENT');
    const { id } = createSession('stop ' + sc.label, 'test-model', undefined, cwd);
    db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=?, permission_profile=? WHERE id=?')
      .run(provider.id, 'test-model', cwd, 'default', id);

    if (sc.existing) {
      // A genuine earlier turn in the same session via /chat.
      t.mock.method(globalThis, 'fetch', async () => sseAnswer('上一轮已完成答复'));
      const prior = await chatPOST(chatReq(id, '上一轮问题'));
      assert.equal(prior.status, 200);
      await waitCollect(id);
      t.mock.restoreAll();
    }

    let modelCalls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      modelCalls++;
      const args = sc.tool === 'Write'
        ? { file_path: targetFile, content: 'SHOULD_NOT_EXIST' }
        : { file_path: targetFile, old_string: 'ORIGINAL_CONTENT', new_string: 'SHOULD_NOT_EXIST' };
      return sseToolCall(sc.tool, args);
    });

    const registry = getStreamRegistry();
    const origRegister = registry.register.bind(registry);
    let interruptedOnce = false;
    t.mock.method(registry, 'register', function (
      sid: string,
      factory: (abortController: AbortController, generationId: string) => ReadableStream,
      opts: Record<string, unknown>,
    ) {
      if (sc.phase === 'pre') {
        runCrossProcessInterrupt(sid);
        interruptedOnce = true;
        return origRegister(sid, factory, opts as never);
      }
      return origRegister(sid, (abortController, generationId) => {
        runCrossProcessInterrupt(sid);
        interruptedOnce = true;
        return factory(abortController, generationId);
      }, opts as never);
    });

    const res = await chatPOST(chatReq(id, `请用 ${sc.tool} 修改 ${targetFile}`));
    const body = await res.json() as Record<string, unknown>;
    assert.equal(interruptedOnce, true, `${sc.label}: ${res.status} ${JSON.stringify(body)}`);
    if (sc.phase === 'pre') {
      assert.equal(res.status, 409, JSON.stringify(body));
      assert.equal(body.code, 'CHAT_STOPPED_BEFORE_START');
    } else {
      assert.ok(res.status === 200 || res.status === 409, JSON.stringify(body));
      await waitCollect(id);
    }

    assert.equal(modelCalls, 0, `${sc.label}: model calls must be zero`);
    if (sc.existing) assert.equal(fs.readFileSync(targetFile, 'utf8'), 'ORIGINAL_CONTENT');
    else assert.equal(fs.existsSync(targetFile), false, `${sc.label}: Write must not create file`);
    if (sc.phase === 'pre') {
      // A stopped pre-registration preparation must not leave a running C or started generation.
      assert.equal(db.prepare("SELECT count(*) FROM stream_generations WHERE session_id=? AND state='running' AND business_outcome='completed'").pluck().get(id), 0);
    }
    t.mock.restoreAll();
  }
});

// ── #137 ────────────────────────────────────────────────────────────────────

test('#137 residual ended=0 unsealed C after child exit and B-lock cross-process retry never report C inProgress', { timeout: 120_000 }, async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  // Real child process prepares/dispatches C, opens SDK producer (ended=0), then exits hard.
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);
  const childOut = runChild(`
    (async () => {
      const dbMod = require('./src/lib/db/index.ts');
      const rt = require('./src/lib/session-store/runtime.ts');
      const locks = require('./src/lib/db/locks.ts');
      const db = dbMod.getDb();
      const claims = new dbMod.ContinueClaimStore(db);
      const prep = claims.prepareManualClaim({ sessionId: ${JSON.stringify(parent.id)}, parentGenerationId: ${JSON.stringify(parent.parentGenerationId)} });
      const disp = claims.dispatchClaim({ sessionId: ${JSON.stringify(parent.id)}, parentGenerationId: ${JSON.stringify(parent.parentGenerationId)} });
      if (!disp.dispatched) throw new Error('child dispatch failed');
      await rt.createAppSessionRuntime(${JSON.stringify(parent.id)}, prep.claim.child_generation_id);
      locks.acquireSessionLock(${JSON.stringify(parent.id)}, 'child-c-lock', 'process:' + process.pid + ':c', 600);
      dbMod.closeDb();
      require('node:fs').writeSync(1, prep.claim.child_generation_id);
      process.exit(0);
    })().catch(err => { require('node:fs').writeSync(2, String(err && err.stack || err)); process.exit(1); });
  `);
  const childId = childOut.trim();
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { fetchCalls++; return sseAnswer('不应重放'); });
  // Two reconciliations after reopening/cross-process maintenance (with +31s advanced clock).
  resetStaleRuntimeState();
  resetStaleRuntimeState();
  new StreamGenerationStore(db).interruptUncommittedGenerations(Date.now() + 31_000, true, { protectSameProcessClaims: true });
  releaseSessionLock(parent.id, 'child-c-lock');
  const cRow = db.prepare('SELECT interrupted_at, business_outcome FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(parent.id, childId) as { interrupted_at: number | null; business_outcome: string };
  assert.equal(cRow.interrupted_at !== null || cRow.business_outcome === 'interrupted', true);
  assert.equal(db.prepare('SELECT sealed FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?').pluck().get(parent.id, childId), 0);
  assert.ok(db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? AND ended=0').get(parent.id, childId));

  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.notEqual(body.inProgress, true, JSON.stringify(body));
    assert.equal(body.generationId, childId);
  }
  assert.equal(fetchCalls, 0);

  // Variant 2: C ended=1 unsealed while ordinary B holds the session lock (cross-process lock branch).
  const v2 = await makeParent();
  markInterrupted(v2.db, v2.id, v2.parentGenerationId);
  const claims = new ContinueClaimStore(v2.db);
  const prep = claims.prepareManualClaim({ sessionId: v2.id, parentGenerationId: v2.parentGenerationId });
  const c2 = prep.claim.child_generation_id!;
  claims.dispatchClaim({ sessionId: v2.id, parentGenerationId: v2.parentGenerationId });
  v2.db.prepare('INSERT INTO sdk_generation_control (app_session_id,generation_id,sealed) VALUES (?,?,0) ON CONFLICT(app_session_id,generation_id) DO UPDATE SET sealed=0')
    .run(v2.id, c2);
  v2.db.prepare('INSERT INTO sdk_generation_producers (app_session_id,generation_id,producer_id,ended) VALUES (?,?,?,1)')
    .run(v2.id, c2, 'ended-producer-2');
  v2.db.prepare('UPDATE stream_generations SET holder_lock_id=NULL WHERE session_id=? AND generation_id=?').run(v2.id, c2);
  // Hold the lock on a separate process connection so this genuinely exercises a foreign lock.
  runChild(`
    (() => {
      const dbMod = require('./src/lib/db/index.ts');
      const locks = require('./src/lib/db/locks.ts');
      dbMod.getDb();
      if (!locks.acquireSessionLock(${JSON.stringify(v2.id)}, 'foreign-b-lock', 'process:' + process.pid + ':b', 600)) throw new Error('lock failed');
      dbMod.closeDb();
      require('node:fs').writeSync(1, 'locked');
      process.exit(0);
    })();
  `);
  try {
    const res = await continuePOST(continueReq(v2.id, v2.parentGenerationId));
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.notEqual(body.inProgress, true, JSON.stringify(body));
  } finally {
    v2.db.prepare('DELETE FROM session_runtime_locks WHERE session_id=? AND lock_id=?').run(v2.id, 'foreign-b-lock');
  }
  assert.equal(fetchCalls, 0);
});

// ── #138 + cross-process approval timing ────────────────────────────────────

test('#138 cross-process live owner approved C survives child getDb + 31s reconciles and dispatches once', { timeout: 90_000 }, async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);
  const db = parent.db;
  const claims = new ContinueClaimStore(db);
  const prepared = claims.prepareManualClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId });
  const childId = prepared.claim.child_generation_id!;
  const permissionId = 'perm-x-' + crypto.randomUUID();
  db.prepare(`INSERT INTO permission_requests (id,session_id,sdk_session_id,tool_name,tool_input,status,expires_at)
    VALUES (?,?,?,?,?,'pending',?)`)
    .run(permissionId, parent.id, parent.sdkSessionId, 'Write', '{}', new Date(Date.now() + 30 * 60 * 1000).toISOString());
  assert.equal(claims.dispatchClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId }).blockCode, 'PENDING_PERMISSION');
  db.prepare('DELETE FROM session_runtime_locks WHERE session_id=?').run(parent.id);
  db.prepare(`UPDATE sdk_root_leases SET expires_at_ms=? WHERE owner_id IS NOT NULL AND root_session_id IN
    (SELECT root_session_id FROM sdk_session_bindings WHERE app_session_id=?)`).run(Date.now() - 1, parent.id);

  const childOpenDb = () => runChild(`
    (() => {
      const dbMod = require('./src/lib/db/index.ts');
      dbMod.getDb();
      dbMod.closeDb();
      require('node:fs').writeSync(1, 'ok');
      process.exit(0);
    })().catch(err => { require('node:fs').writeSync(2, String(err)); process.exit(1); });
  `);

  // Another process opens SQLite during pending approval + 31s reconciliation: C untouched.
  assert.equal(childOpenDb().trim(), 'ok');
  new StreamGenerationStore(db).interruptUncommittedGenerations(Date.now() + 31_000, true, { protectSameProcessClaims: true });
  assert.equal(db.prepare('SELECT interrupted_at FROM stream_generations WHERE session_id=? AND generation_id=?').pluck().get(parent.id, childId), null);

  // Another process approves, then another 31s reconciliation: C still protected.
  runChild(`
    (() => {
      const dbMod = require('./src/lib/db/index.ts');
      const db = dbMod.getDb();
      db.prepare("UPDATE permission_requests SET status='allow', resolved_at=datetime('now') WHERE id=?").run(${JSON.stringify(permissionId)});
      dbMod.closeDb();
      require('node:fs').writeSync(1, 'approved');
      process.exit(0);
    })().catch(err => { require('node:fs').writeSync(2, String(err)); process.exit(1); });
  `);
  assert.equal(childOpenDb().trim(), 'ok');
  new StreamGenerationStore(db).interruptUncommittedGenerations(Date.now() + 62_000, true, { protectSameProcessClaims: true });
  assert.equal(db.prepare('SELECT interrupted_at FROM stream_generations WHERE session_id=? AND generation_id=?').pluck().get(parent.id, childId), null);

  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('跨进程获批原C'); });
  const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const body = await res.json() as Record<string, unknown>;
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.generationId, childId);
  await waitCollect(parent.id);
  assert.equal(calls, 1);
});

test('#138 dead claim holder (exited while pending approval) is rejected identically immediately and after 31s', { timeout: 120_000 }, async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const deadPid = Number(runChild(`require('node:fs').writeSync(1, String(process.pid)); process.exit(0);`).trim());
  assert.ok(Number.isSafeInteger(deadPid) && deadPid > 0);
  const results: Array<{ status: number; code?: string }> = [];

  for (const delayed of [false, true]) {
    const parent = await makeParent();
    markInterrupted(parent.db, parent.id, parent.parentGenerationId);
    const db = parent.db;
    const claims = new ContinueClaimStore(db);
    const prepared = claims.prepareManualClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId });
    const childId = prepared.claim.child_generation_id!;
    const permissionId = 'perm-dead-' + crypto.randomUUID();
    db.prepare(`INSERT INTO permission_requests (id,session_id,sdk_session_id,tool_name,tool_input,status,expires_at)
      VALUES (?,?,?,?,?,'pending',?)`)
      .run(permissionId, parent.id, parent.sdkSessionId, 'Write', '{}', new Date(Date.now() + 30 * 60 * 1000).toISOString());
    claims.dispatchClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId });
    // Original holder exits while pending; claim owner records that exited PID.
    db.prepare('UPDATE session_continue_claims SET owner=? WHERE session_id=?')
      .run(`process:${deadPid}:continue-claim:exited`, parent.id);
    db.prepare('DELETE FROM session_runtime_locks WHERE session_id=?').run(parent.id);
    db.prepare(`UPDATE sdk_root_leases SET expires_at_ms=? WHERE owner_id IS NOT NULL AND root_session_id IN
      (SELECT root_session_id FROM sdk_session_bindings WHERE app_session_id=?)`).run(Date.now() - 1, parent.id);

    // Another process opens DB and approves.
    runChild(`
      (() => {
        const dbMod = require('./src/lib/db/index.ts');
        const { resetStaleRuntimeState } = require('./src/lib/db/locks.ts');
        const db = dbMod.getDb();
        resetStaleRuntimeState();
        db.prepare("UPDATE permission_requests SET status='allow', resolved_at=datetime('now') WHERE id=?").run(${JSON.stringify(permissionId)});
        dbMod.closeDb();
        process.exit(0);
      })().catch(err => { require('node:fs').writeSync(2, String(err)); process.exit(1); });
    `);
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应启动'); });
    if (delayed) {
      new StreamGenerationStore(db).interruptUncommittedGenerations(Date.now() + 31_000, true, { protectSameProcessClaims: true });
    }
    const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
    const body = await res.json() as Record<string, unknown>;
    results.push({ status: res.status, code: body.code as string | undefined });
    assert.equal(res.status, 409, JSON.stringify(body));
    assert.notEqual(body.started, true);
    assert.equal(calls, 0);
    assert.ok(db.prepare('SELECT business_outcome FROM stream_generations WHERE session_id=? AND generation_id=?')
      .pluck().get(parent.id, childId) !== 'completed');
    t.mock.restoreAll();
  }
  assert.equal(results[0].status, 409);
  assert.deepEqual(results[1], results[0], 'outcome/code must not depend on 31s reconciliation timing');
});

// ── #140 cross-process preset changes from real /chat origin ────────────────

test('#140 cross-process preset baseUrl change / catalog emptied / preset removed reject 0 calls from real /chat A; key rotation control passes', { timeout: 180_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: shutdownPOST } = await import('../../app/api/chat/shutdown/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { replaceProviderPresets, getVendorPresets } = await import('../../lib/provider-catalog-sync');
  const { createFromPreset } = await import('../../lib/provider-service');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  setShutdownToken(t, 'preset140-token');
  const originalPresets = getVendorPresets();
  const toRemote = (p: (typeof originalPresets)[number]) => ({
    ...p, id: 1, description: '', descriptionEn: '', createdAt: '', updatedAt: '', builtin: p.builtin ?? true,
    lockedApiKey: p.lockedApiKey ?? '',
  });
  t.after(() => {
    try { replaceProviderPresets(originalPresets.map(toRemote)); } catch { /* best effort */ }
  });
  const makePreset = (key: string, baseUrl: string, lockedApiKey: string, withModel = true) => ({
    id: 1, key, name: key, description: '', descriptionEn: '', protocol: 'openai' as const,
    authStyle: 'api_key' as const, baseUrl,
    defaultModels: withModel ? [{ modelId: 'preset-model', displayName: 'Preset Model', contextWindow: 100000 }] : [],
    fields: [], iconKey: 'x', builtin: true, lockedApiKey, createdAt: '', updatedAt: '',
  });

  const runVariant = async (mode: 'url' | 'empty' | 'remove' | 'rotate') => {
    const key = 'preset-' + mode + '-' + crypto.randomUUID().slice(0, 8);
    const baseUrl = 'https://old-' + mode + '.invalid/v1';
    replaceProviderPresets([...getVendorPresets().map(toRemote), makePreset(key, baseUrl, 'preset-key-1')]);
    const provider = createFromPreset(key);
    const cwd = process.env.ZERONE_DATA_DIR!;
    const { id } = createSession('preset ' + mode, 'preset-model', undefined, cwd);
    db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'preset-model', cwd, id);

    let modelCalls = 0;
    const urls: string[] = [];
    const authHeaders: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
      modelCalls++;
      urls.push(String(url));
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization
        ?? (init?.headers as Record<string, string> | undefined)?.Authorization ?? '';
      authHeaders.push(String(auth));
      if (mode === 'rotate' && modelCalls > 1) return sseAnswer('换钥后续跑成功');
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        if (init?.signal?.aborted) onAbort();
        else init?.signal?.addEventListener('abort', onAbort, { once: true });
      });
    });

    // Real /chat origin A, shut down before first packet with evidence-write failure -> interrupted A.
    const chat = await chatPOST(new NextRequest('http://localhost/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: id, content: '预设跨进程测试原任务', model: 'preset-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
    }));
    assert.equal(chat.status, 200, await chat.clone().text());
    await waitUntil(() => modelCalls === 1, 'preset A request not started');
    const parentGenerationId = db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1')
      .pluck().get(id) as string;
    const dropTrigger = await installEvidenceTrigger(id, parentGenerationId);
    try {
      const shutdown = await shutdownPOST(new Request('http://localhost/api/chat/shutdown', {
        method: 'POST', headers: { authorization: 'Bearer preset140-token' },
      }));
      assert.equal(shutdown.status, 200);
      await waitCollect(id);
      resetShutdownGateForTests(); // simulate restarted process after shutdown drain
    } finally {
      dropTrigger();
    }
    resetStaleRuntimeState();

    // Process 2 mutates presets via replaceProviderPresets; process 1 has no cache clear.
    const norm = `const m = require('./src/lib/provider-catalog-sync.ts'); const toRemote = p => ({ ...p, id: 1, description: '', descriptionEn: '', createdAt: '', updatedAt: '', builtin: !!p.builtin });`;
    const mutateBody = mode === 'url'
      ? `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, baseUrl: 'https://new-url.invalid/v1' } : p); m.replaceProviderPresets(list.map(toRemote));`
      : mode === 'empty'
        ? `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, defaultModels: [] } : p); m.replaceProviderPresets(list.map(toRemote));`
        : mode === 'remove'
          ? `m.replaceProviderPresets(m.getVendorPresets().filter(p => p.key !== ${JSON.stringify(key)}).map(toRemote));`
          : `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, lockedApiKey: 'preset-key-2' } : p); m.replaceProviderPresets(list.map(toRemote));`;
    runChild(`(() => { ${norm} ${mutateBody} process.exit(0); })()`);

    const res = await continuePOST(continueReq(id, parentGenerationId));
    const body = await res.json() as Record<string, unknown>;
    if (mode === 'rotate') {
      assert.equal(res.status, 200, JSON.stringify(body));
      await waitCollect(id);
      assert.equal(modelCalls, 2);
      assert.match(authHeaders[1], /preset-key-2/, 'rotated non-empty key is used without putting it in digest');
    } else {
      assert.equal(res.status, 409, `${mode}: ${JSON.stringify(body)}`);
      assert.equal(body.code, 'BOUND_PROVIDER_CONFIG_CHANGED', `${mode}: ${JSON.stringify(body)}`);
      assert.equal(modelCalls, 1, `${mode}: zero outbound model calls after drift`);
      assert.ok(urls.every(u => !u.includes('new-url.invalid')), 'never call mutated/new address');
    }
    t.mock.restoreAll();
  };

  await runVariant('url');
  await runVariant('empty');
  await runVariant('remove');
  await runVariant('rotate');
});

// ── #123 B appended between config resolution and root lease ────────────────

test('#123 real user instruction B appended via messages POST after CAS/config resolution before root lease yields 0 model calls and manual block', { timeout: 90_000 }, async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: messagesPOST } = await import('../../app/api/chat/sessions/[id]/messages/route');
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);

  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { modelCalls++; return sseAnswer('不应包含 B 的旧请求'); });

  const svc = await getMemoryService();
  const origBind = svc.bind.bind(svc);
  let armed = false;
  let bPromise: Promise<unknown> | null = null;
  t.mock.method(svc, 'bind', async (context: Parameters<typeof svc.bind>[0], policy?: Parameters<typeof svc.bind>[1]) => {
    if (armed && context.sessionId === parent.id && !bPromise) {
      // Model/protocol/cwd config has been resolved above; root lease is acquired
      // only after resolveAgentStreamConfig returns and memory bind completes.
      bPromise = messagesPOST(
        new NextRequest(`http://localhost/api/chat/sessions/${parent.id}/messages`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: '抢占前插入的新指令B' }),
        }),
        { params: Promise.resolve({ id: parent.id }) },
      ).then(async res => {
        assert.equal(res.status, 201, await res.clone().text());
        return res;
      });
    }
    const session = await origBind(context, policy);
    if (bPromise) await bPromise;
    return session;
  });

  armed = true;
  const started = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const startedBody = await started.json() as Record<string, unknown>;
  if (started.status === 200) await waitCollect(parent.id);
  assert.ok(bPromise, 'B append must have been triggered');
  await bPromise;
  await waitUntil(() => {
    const claim = new ContinueClaimStore(parent.db).getClaim(parent.id, parent.parentGenerationId);
    return claim?.status === 'rejected' || modelCalls > 0;
  }, 'claim was not rejected after B append');
  assert.equal(modelCalls, 0, 'no outbound model request may contain A+B or start old A');

  const claim = new ContinueClaimStore(parent.db).getClaim(parent.id, parent.parentGenerationId)!;
  assert.equal(claim.status, 'rejected');
  assert.equal(claim.reject_reason, 'newer_user_instruction_manual_required');
  const child = parent.db.prepare('SELECT business_outcome, commit_token FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(parent.id, startedBody.generationId as string) as { business_outcome: string; commit_token: string | null };
  assert.notEqual(child.business_outcome, 'completed');

  const retry = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const retryBody = await retry.json() as Record<string, unknown>;
  assert.equal(retry.status, 409, JSON.stringify(retryBody));
  assert.equal(retryBody.code, 'NEWER_USER_INSTRUCTION_MANUAL_REQUIRED');
  assert.equal(modelCalls, 0);
});
