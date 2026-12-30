import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import {
  createSession, createProvider, closeDb, getDb,
  StreamGenerationStore, ContinueClaimStore,
  acquireSessionLock, releaseSessionLock, resetStaleRuntimeState,
} from '../../lib/db';
import { createAppSessionRuntime } from '../../lib/session-store/runtime';
import { appendSessionMessage } from '../../lib/session-store/operations';
import { getPendingCollect } from '../../lib/pending-collects';
import { resetShutdownGateForTests } from '../../lib/shutdown-gate';

test.beforeEach(() => resetShutdownGateForTests());
test.afterEach(() => resetShutdownGateForTests());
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

function runChildInterrupt(sessionId: string): { status: number; body: Record<string, unknown> } {
  const out = runChild(`
    (async () => {
      const route = require('./src/app/api/chat/interrupt/route.ts');
      const { NextRequest } = require('next/server');
      const dbMod = require('./src/lib/db/index.ts');
      const res = await route.POST(new NextRequest('http://localhost/api/chat/interrupt', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: ${JSON.stringify(sessionId)} }),
      }));
      const body = await res.json();
      dbMod.closeDb();
      require('node:fs').writeSync(1, '\\nRESULT:' + JSON.stringify({ status: res.status, body }));
      process.exit(0);
    })().catch(err => { require('node:fs').writeSync(2, String(err && err.stack || err)); process.exit(1); });
  `);
  const line = out.split('\n').find(l => l.startsWith('RESULT:'));
  assert.ok(line, `interrupt child produced no result: ${out}`);
  return JSON.parse(line.slice('RESULT:'.length));
}

/** Spawn async child from a synchronously paused main thread and wait for its DB commit marker. */
function interruptWhileMainPaused(sessionId: string): { status: number; body: Record<string, unknown> } {
  const marker = path.join(process.env.ZERONE_DATA_DIR!, 'stop-marker-' + crypto.randomUUID() + '.json');
  const code = `
    (async () => {
      const route = require('./src/app/api/chat/interrupt/route.ts');
      const { NextRequest } = require('next/server');
      const dbMod = require('./src/lib/db/index.ts');
      const fs = require('node:fs');
      const res = await route.POST(new NextRequest('http://localhost/api/chat/interrupt', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: ${JSON.stringify(sessionId)} }),
      }));
      const body = await res.json();
      dbMod.closeDb();
      fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ status: res.status, body }));
      process.exit(0);
    })().catch(err => { require('node:fs').writeSync(2, String(err && err.stack || err)); process.exit(1); });
  `;
  const child = spawn(process.execPath, [
    './node_modules/tsx/dist/cli.mjs', '--import', './src/__tests__/unit/setup.ts', '--eval', code,
  ], { cwd: repoRoot, env: childEnv(), stdio: 'ignore' });
  const view = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 25_000;
  while (!fs.existsSync(marker) && Date.now() < deadline) {
    Atomics.wait(view, 0, 0, 20);
  }
  const done = fs.existsSync(marker);
  try { child.kill('SIGKILL'); } catch { /* exited */ }
  if (!done) {
    assert.fail(`cross-process interrupt timed out for ${sessionId}`);
  }
  const result = JSON.parse(fs.readFileSync(marker, 'utf8')) as { status: number; body: Record<string, unknown> };
  fs.rmSync(marker, { force: true });
  return result;
}

async function waitUntil(predicate: () => boolean, message: string, timeoutMs = 15_000): Promise<void> {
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

function setShutdownToken(t: { after: (fn: () => void) => void }, token: string): void {
  const prev = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  process.env.ZERONE_CRON_SHUTDOWN_TOKEN = token;
  t.after(() => {
    if (prev === undefined) delete process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
    else process.env.ZERONE_CRON_SHUTDOWN_TOKEN = prev;
  });
}

async function makeParent(opts: {
  messages?: Array<{ message: NormalizedMessageParam; contextAppend?: boolean }>;
  providerId?: string;
} = {}) {
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const provider = opts.providerId ? { id: opts.providerId } : createProvider({
    name: 'sixth-provider-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only',
    base_url: 'https://sixth-test.invalid/v1',
  });
  const cwd = process.env.ZERONE_DATA_DIR!;
  const { id } = createSession('Sixth parent', 'test-model', undefined, cwd);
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

test.after(async () => {
  getStreamRegistry().dispose();
  await stopMemoryService();
  closeDb();
});

// ── #150 / #455: clean pre-first-packet interruption after drain, handoff, or lost terminal/evidence ──

test('#455 real /chat clean pre-first-packet interruption resumes manually once across normal drain and lost writes', { timeout: 180_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: shutdownPOST } = await import('../../app/api/chat/shutdown/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  setShutdownToken(t, 'resume455-token');
  t.mock.method(globalThis, 'fetch', async () => sseAnswer('占位'));

  for (const variant of ['normal-drain', 'terminal-write-rejected', 'evidence-write-rejected'] as const) {
    const provider = createProvider({ name: 'p455-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://p455.invalid/v1' });
    const cwd = process.env.ZERONE_DATA_DIR!;
    const { id } = createSession('resume455-' + variant, 'test-model', undefined, cwd);
    db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, id);

    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
      calls++;
      if (calls === 1) {
        return new Promise<Response>((_resolve, reject) => {
          const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
          if (init?.signal?.aborted) onAbort();
          else init?.signal?.addEventListener('abort', onAbort, { once: true });
        });
      }
      return sseAnswer('续跑后的完整答复');
    });

    const chat = await chatPOST(chatReq(id, '首包前关停'));
    assert.equal(chat.status, 200, await chat.clone().text());
    await waitUntil(() => calls === 1, 'first model request not started');
    const parentId = db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1')
      .pluck().get(id) as string;

    const triggerName = 't455_' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    if (variant === 'terminal-write-rejected') {
      db.exec(`CREATE TEMP TRIGGER ${triggerName} BEFORE UPDATE OF terminal_seq ON stream_generations
        WHEN new.generation_id='${parentId}' BEGIN SELECT RAISE(ABORT,'injected terminal write failure'); END;`);
    } else if (variant === 'evidence-write-rejected') {
      db.exec(`CREATE TEMP TRIGGER ${triggerName} BEFORE UPDATE OF stream_end_evidence ON stream_generations
        WHEN new.generation_id='${parentId}' BEGIN SELECT RAISE(ABORT,'injected evidence write failure'); END;`);
    }
    try {
      const shutdown = await shutdownPOST(new Request('http://localhost/api/chat/shutdown', {
        method: 'POST', headers: { authorization: 'Bearer resume455-token' },
      }));
      assert.equal(shutdown.status, 200);
      await waitCollect(id);
      resetShutdownGateForTests(); // simulate restarted process after shutdown drain
    } finally {
      if (variant !== 'normal-drain') db.exec(`DROP TRIGGER IF EXISTS ${triggerName}`);
    }
    resetStaleRuntimeState();

    const before = db.prepare(`SELECT commit_token, state, business_outcome, stream_end_evidence,
      (SELECT sealed FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?) AS sealed
      FROM stream_generations WHERE session_id=? AND generation_id=?`).get(id, parentId, id, parentId) as Record<string, unknown>;
    assert.equal(before.sealed, 1, `${variant}: ${JSON.stringify(before)}`);
    if (variant === 'normal-drain') assert.ok(before.commit_token, JSON.stringify(before));
    if (variant === 'terminal-write-rejected') assert.equal(before.stream_end_evidence, 'interrupted');
    if (variant === 'evidence-write-rejected') assert.equal(before.stream_end_evidence, null);

    const cont = await continuePOST(continueReq(id, parentId));
    const body = await cont.json() as Record<string, unknown>;
    assert.equal(cont.status, 200, `${variant}: ${JSON.stringify(body)}`);
    assert.equal(body.started, true, `${variant}: ${JSON.stringify(body)}`);
    assert.ok(body.generationId);
    await waitCollect(id);
    assert.equal(calls, 2, `${variant}: exactly one continuation request`);

    const retry = await continuePOST(continueReq(id, parentId));
    const retryBody = await retry.json() as Record<string, unknown>;
    assert.equal(retry.status, 200, `${variant} retry: ${JSON.stringify(retryBody)}`);
    assert.equal(retryBody.generationId, body.generationId);
    assert.notEqual(retryBody.started, true);
    assert.equal(calls, 2, `${variant}: retry never creates/runs another C`);
    t.mock.restoreAll();
  }
});

test('#455 preserves half-answer, unsealed, unknown-write and user-cancel refusals after clean-interrupt rule', { timeout: 60_000 }, async () => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const half = await makeParent({ messages: [{ message: { role: 'assistant', content: [{ type: 'text', text: '半句不能续跑' }] } }] });
  markInterrupted(half.db, half.id, half.parentGenerationId);
  assert.equal((await continuePOST(continueReq(half.id, half.parentGenerationId))).status, 409);

  const cancel = await makeParent();
  markInterrupted(cancel.db, cancel.id, cancel.parentGenerationId);
  cancel.db.prepare("UPDATE stream_generations SET stop_intent='user_cancel' WHERE session_id=? AND generation_id=?")
    .run(cancel.id, cancel.parentGenerationId);
  assert.equal((await continuePOST(continueReq(cancel.id, cancel.parentGenerationId))).status, 409);

  const unsealed = await makeParent();
  markInterrupted(unsealed.db, unsealed.id, unsealed.parentGenerationId);
  unsealed.db.prepare('UPDATE sdk_generation_control SET sealed=0 WHERE app_session_id=? AND generation_id=?')
    .run(unsealed.id, unsealed.parentGenerationId);
  assert.equal((await continuePOST(continueReq(unsealed.id, unsealed.parentGenerationId))).status, 409);

  const writeParent = await makeParent({ messages: [{ message: {
    role: 'assistant', content: [{ type: 'tool_use', id: 'w-unknown', name: 'Write', input: { file_path: '/tmp/x' } }],
  } }] });
  markInterrupted(writeParent.db, writeParent.id, writeParent.parentGenerationId);
  const unknownWrite = await continuePOST(continueReq(writeParent.id, writeParent.parentGenerationId));
  const unknownBody = await unknownWrite.json() as { code?: string };
  assert.equal(unknownWrite.status, 409);
  assert.equal(unknownBody.code, 'SIDE_EFFECT_RESULT_UNKNOWN');
});

// ── #152 / #456: holder_lock_id atomic with dispatch and protected cross-process retry ──

test('#456 holder_lock_id is written with dispatch CAS and cross-process retry never settles another live holder', { timeout: 90_000 }, async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const parent = await makeParent();
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);
  const claims = new ContinueClaimStore(parent.db);
  const prepared = claims.prepareManualClaim({ sessionId: parent.id, parentGenerationId: parent.parentGenerationId });
  const childId = prepared.claim.child_generation_id!;
  const holderLockId = 'holder-' + crypto.randomUUID();
  assert.equal(acquireSessionLock(parent.id, holderLockId, 'continue-test-holder', 600), true);

  const dispatched = claims.dispatchClaim({
    sessionId: parent.id,
    parentGenerationId: parent.parentGenerationId,
    holderLockId,
  });
  assert.equal(dispatched.dispatched, true, JSON.stringify(dispatched));
  // Cross-process reader immediately after dispatchClaim() sees holder_lock_id.
  const visibleLock = runChild(`
    const dbMod = require('./src/lib/db/index.ts');
    const v = dbMod.getDb().prepare('SELECT holder_lock_id FROM stream_generations WHERE session_id=? AND generation_id=?')
      .pluck().get(${JSON.stringify(parent.id)}, ${JSON.stringify(childId)});
    dbMod.closeDb(); process.stdout.write(String(v));
  `).trim();
  assert.equal(visibleLock, holderLockId);

  const retryOut = runChild(`
    (async () => {
      const route = require('./src/app/api/chat/continue/route.ts');
      const { NextRequest } = require('next/server');
      const dbMod = require('./src/lib/db/index.ts');
      const res = await route.POST(new NextRequest('http://localhost/api/chat/continue', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: ${JSON.stringify(parent.id)}, expectedGenerationId: ${JSON.stringify(parent.parentGenerationId)} }),
      }));
      const body = await res.json();
      dbMod.closeDb();
      require('node:fs').writeSync(1, '\\nRESULT:' + JSON.stringify({ status: res.status, body }));
      process.exit(0);
    })().catch(err => { require('node:fs').writeSync(2, String(err && err.stack || err)); process.exit(1); });
  `);
  const retryLine = retryOut.split('\n').find(l => l.startsWith('RESULT:'))!;
  const retry = JSON.parse(retryLine.slice('RESULT:'.length)) as { status: number; body: Record<string, unknown> };
  assert.equal(retry.status, 200, JSON.stringify(retry));
  assert.equal(retry.body.generationId, childId);
  assert.equal(retry.body.inProgress, true);
  const row = parent.db.prepare('SELECT holder_lock_id, interrupted_at, state, commit_token FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get(parent.id, childId) as { holder_lock_id: string; interrupted_at: number | null; state: string; commit_token: string | null };
  assert.equal(row.holder_lock_id, holderLockId);
  assert.equal(row.interrupted_at, null, 'cross-process retry must not mark active C interrupted');
  assert.equal(row.state, 'running');
  assert.equal(claims.getClaim(parent.id, parent.parentGenerationId)?.status, 'dispatched');

  releaseSessionLock(parent.id, holderLockId);
  // Without the matching holder lock (and without a dead claim owner), a
  // different process still must not rewrite/settle C.
  const noHolderRetry = runChild(`
    (async () => {
      const route = require('./src/app/api/chat/continue/route.ts');
      const { NextRequest } = require('next/server');
      const dbMod = require('./src/lib/db/index.ts');
      const res = await route.POST(new NextRequest('http://localhost/api/chat/continue', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: ${JSON.stringify(parent.id)}, expectedGenerationId: ${JSON.stringify(parent.parentGenerationId)} }),
      }));
      const body = await res.json();
      dbMod.closeDb();
      require('node:fs').writeSync(1, '\\nRESULT:' + JSON.stringify({ status: res.status, body }));
      process.exit(0);
    })().catch(err => { require('node:fs').writeSync(2, String(err && err.stack || err)); process.exit(1); });
  `);
  const line2 = noHolderRetry.split('\n').find(l => l.startsWith('RESULT:'))!;
  const retry2 = JSON.parse(line2.slice('RESULT:'.length)) as { status: number; body: { code?: string } };
  assert.equal(retry2.status, 409, JSON.stringify(retry2));
  assert.equal(retry2.body.code, 'CONTINUE_CHILD_HOLDER_UNVERIFIED_MANUAL_REQUIRED');
  assert.equal((parent.db.prepare('SELECT interrupted_at FROM stream_generations WHERE session_id=? AND generation_id=?').pluck()
    .get(parent.id, childId) as number | null), null);

  // Original holder resumes C cleanly and its first handoff commits without the
  // historical 'Interrupted generation cannot become terminal' failure.
  const runtime = await createAppSessionRuntime(parent.id, childId);
  const sdkSessionId = runtime.agentOptions.sessionId!;
  const binding = { appSessionId: parent.id, sessionId: sdkSessionId, rootSessionId: sdkSessionId };
  try {
    await runtime.run(() => appendSessionMessage(runtime.store, runtime.coordinator, binding,
      { role: 'assistant', content: [{ type: 'text', text: '原持有者恢复的完整答复' }] }, true));
  } finally {
    await runtime.close();
  }
  new StreamGenerationStore(parent.db).recordStreamEndEvidence(parent.id, childId, 'completed');
  let modelCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => { modelCalls++; return sseAnswer('不应重跑'); });
  const finish = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const finishBody = await finish.json() as Record<string, unknown>;
  assert.equal(finish.status, 200, JSON.stringify(finishBody));
  assert.equal(modelCalls, 0);
  assert.ok(parent.db.prepare('SELECT commit_token FROM stream_generations WHERE session_id=? AND generation_id=?').pluck()
    .get(parent.id, childId));
});

// ── #161 / #461: atomic lock + running + preparation and honest idle interrupt ──

test('#461 ordinary admission is atomic and route-entry/post-entry cross-process stops yield 409 with zero calls/writes', { timeout: 180_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: interruptPOST } = await import('../../app/api/chat/interrupt/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const cwd = process.env.ZERONE_DATA_DIR!;

  // Idle session without any active lock/generation/preparation must report not accepted.
  const idleProvider = createProvider({ name: 'idle461-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://idle461.invalid/v1' });
  const idleSession = createSession('idle461', 'test-model', undefined, cwd).id;
  db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(idleProvider.id, 'test-model', cwd, idleSession);
  const idleStop = await interruptPOST(new NextRequest('http://localhost/api/chat/interrupt', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: idleSession }),
  }));
  const idleBody = await idleStop.json() as { accepted?: boolean; status?: string; targetGenerationId?: string | null };
  assert.equal(idleStop.status, 200);
  assert.equal(idleBody.accepted, false, JSON.stringify(idleBody));
  assert.equal(idleBody.status, 'no_active_target');
  assert.equal(idleBody.targetGenerationId, null);

  for (const phase of ['entry', 'after'] as const) {
    for (const existing of [false, true]) {
      for (const tool of ['text', 'Edit'] as const) {
        if (tool === 'text' && existing) continue;
        const provider = createProvider({ name: 'p461-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://p461.invalid/v1' });
        const targetFile = path.join(cwd, `edit461-${phase}-${existing}-${crypto.randomUUID()}.txt`);
        if (existing) fs.writeFileSync(targetFile, 'ORIGINAL');
        const { id } = createSession('p461', 'test-model', undefined, cwd);
        db.prepare("UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=?, permission_profile='default' WHERE id=?")
          .run(provider.id, 'test-model', cwd, id);
        if (existing) {
          t.mock.method(globalThis, 'fetch', async () => sseAnswer('上一轮完成答复'));
          const prior = await chatPOST(chatReq(id, '上一轮'));
          assert.equal(prior.status, 200);
          await waitCollect(id);
          t.mock.restoreAll();
        }

        let modelCalls = 0;
        t.mock.method(globalThis, 'fetch', async () => {
          modelCalls++;
          return sseToolCall(tool === 'Edit' ? 'Edit' : 'Write', tool === 'Edit'
            ? { file_path: targetFile, old_string: 'ORIGINAL', new_string: 'MUTATED' }
            : { file_path: targetFile, content: 'MUTATED' });
        });
        let hookCalls = 0;
        const origBegin = ContinueClaimStore.prototype.beginPreparation;
        t.mock.method(ContinueClaimStore.prototype, 'beginPreparation', function (
          this: ContinueClaimStore, sid: string, parentGenerationId: string, prepId: string, now?: number,
        ) {
          if (sid === id && prepId.startsWith('chat-prep-')) {
            hookCalls++;
            if (phase === 'entry') runChildInterrupt(sid);
            origBegin.call(this, sid, parentGenerationId, prepId, now);
            if (phase === 'after') runChildInterrupt(sid);
            return;
          }
          origBegin.call(this, sid, parentGenerationId, prepId, now);
        });

        const res = await chatPOST(chatReq(id, tool === 'Edit' ? `用 Edit 修改 ${targetFile}` : `写文件 ${targetFile}`));
        const body = await res.json() as Record<string, unknown>;
        assert.equal(hookCalls, 1, `${phase}/${existing}/${tool}: ${res.status} ${JSON.stringify(body)}`);
        assert.equal(res.status, 409, JSON.stringify(body));
        assert.equal(body.code, 'CHAT_STOPPED_BEFORE_START', JSON.stringify(body));
        assert.equal(modelCalls, 0, `${phase}/${existing}/${tool}: zero model requests after accepted stop`);
        if (existing) assert.equal(fs.readFileSync(targetFile, 'utf8'), 'ORIGINAL');
        else assert.equal(fs.existsSync(targetFile), false);
        assert.equal(db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id=?').pluck().get(id), 0);
        t.mock.restoreAll();
      }
    }
  }
});

// ── #155 / #458: ordinary durable stop gate immediately before every outbound request ──

function installLoadTodosStopBreakpoint(
  t: { after: (fn: () => void) => void },
  sessionId: string,
  shouldStop: (modelCalls: number, loadCount: number) => boolean,
  getModelCalls: () => number,
): { interrupted: () => boolean } {
  const db = getDb();
  const origPrepare = db.prepare.bind(db);
  let stopped = false;
  let loadCount = 0;
  const raw = db as unknown as { prepare: (sql: string, ...args: unknown[]) => unknown };
  raw.prepare = function (sql: string, ...args: unknown[]) {
    if (!stopped && sql === 'SELECT * FROM sdk_sessions WHERE session_id = ?') {
      const stack = new Error().stack ?? '';
      if (stack.includes('loadTodos')) {
        loadCount++;
        const modelCalls = getModelCalls();
        if (shouldStop(modelCalls, loadCount)) {
          // Only pause once input receipt has committed and before model call.
          const receiptCount = (origPrepare('SELECT count(*) FROM session_input_receipts WHERE app_session_id=?').pluck() as { get: (s: string) => number }).get(sessionId);
          if (receiptCount >= 1) {
            stopped = true;
            interruptWhileMainPaused(sessionId);
          }
        }
      }
    }
    return (origPrepare as unknown as (sql: string, ...a: unknown[]) => unknown)(sql, ...args);
  };
  t.after(() => { Reflect.deleteProperty(db, 'prepare'); });
  return { interrupted: () => stopped };
}

test('#458 ordinary pre-outbound stop gate blocks first and second model request at loadTodos breakpoint', { timeout: 180_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const cwd = process.env.ZERONE_DATA_DIR!;

  // First request: new and existing sessions, 1 receipt + 0 calls -> cross-process stop -> 0 outbound calls.
  for (const existing of [false, true]) {
    const provider = createProvider({ name: 'p458-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://p458.invalid/v1' });
    const { id } = createSession('p458', 'test-model', undefined, cwd);
    db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'test-model', cwd, id);
    if (existing) {
      t.mock.method(globalThis, 'fetch', async () => sseAnswer('旧轮次答复'));
      const prior = await chatPOST(chatReq(id, '旧问题'));
      assert.equal(prior.status, 200);
      await waitCollect(id);
      t.mock.restoreAll();
    }
    let modelCalls = 0;
    t.mock.method(globalThis, 'fetch', async () => { modelCalls++; return sseAnswer('绝不应发出的普通请求'); });
    const probe = installLoadTodosStopBreakpoint(t, id, () => true, () => modelCalls);
    const res = await chatPOST(chatReq(id, '首包前停止普通发送'));
    if (res.status === 200) await waitCollect(id);
    assert.equal(probe.interrupted(), true, `existing=${existing}: loadTodos breakpoint was not reached`);
    assert.equal(modelCalls, 0, `existing=${existing}: stop before first outbound must keep modelCalls=0`);
    const gen = db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1').pluck().get(id) as string;
    assert.equal(db.prepare('SELECT stop_intent FROM stream_generations WHERE session_id=? AND generation_id=?').pluck().get(id, gen), 'user_cancel');
    Reflect.deleteProperty(db, 'prepare');
    t.mock.restoreAll();
  }

  // Second tool round: first Write succeeded; stop at next turn's loadTodos keeps calls at 1 and never rewrites.
  {
    const provider = createProvider({ name: 'p458-tool-' + crypto.randomUUID(), protocol: 'openai', api_key: 'test-only', base_url: 'https://p458t.invalid/v1' });
    const targetFile = path.join(cwd, 'p458-write-' + crypto.randomUUID() + '.txt');
    const { id } = createSession('p458-tool', 'test-model', undefined, cwd);
    db.prepare("UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=?, permission_profile='full_access' WHERE id=?").run(provider.id, 'test-model', cwd, id);
    let modelCalls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      modelCalls++;
      if (modelCalls === 1) return sseToolCall('Write', { file_path: targetFile, content: 'ONCE_ONLY' });
      return sseAnswer('第二轮绝不应发出');
    });
    const probe = installLoadTodosStopBreakpoint(t, id, (calls) => calls === 1, () => modelCalls);
    const res = await chatPOST(chatReq(id, '写一次后停止第二轮'));
    if (res.status === 200) await waitCollect(id);
    assert.equal(probe.interrupted(), true, 'second-round loadTodos breakpoint was not reached');
    assert.equal(modelCalls, 1, 'second outbound request after stop must be blocked');
    assert.equal(fs.readFileSync(targetFile, 'utf8'), 'ONCE_ONLY');
    Reflect.deleteProperty(db, 'prepare');
    t.mock.restoreAll();
  }
});

// ── #153 / #457 and #157 / #459: pre-outbound bound config and branch checks under root lease ──

test('#457 five preset drift actions at memory.bind block outbound with zero calls; non-empty rotation keeps frozen credential and succeeds', { timeout: 240_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: shutdownPOST } = await import('../../app/api/chat/shutdown/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { replaceProviderPresets, getVendorPresets, getPreset } = await import('../../lib/provider-catalog-sync');
  const { createFromPreset } = await import('../../lib/provider-service');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  setShutdownToken(t, 'drift457-token');
  const originalPresets = getVendorPresets();
  const toRemote = (p: (typeof originalPresets)[number]) => ({
    ...p, id: 1, description: '', descriptionEn: '', createdAt: '', updatedAt: '', builtin: p.builtin ?? true,
    lockedApiKey: p.lockedApiKey ?? '',
  });
  t.after(() => { try { replaceProviderPresets(originalPresets.map(toRemote)); } catch { /* best effort */ } });
  const makePreset = (key: string, baseUrl: string, lockedApiKey: string) => ({
    id: 1, key, name: key, description: '', descriptionEn: '', protocol: 'openai' as const,
    authStyle: 'api_key' as const, baseUrl,
    defaultModels: [{ modelId: 'preset-model', displayName: 'Preset Model', contextWindow: 100000 }],
    fields: [], iconKey: 'x', builtin: true, lockedApiKey, createdAt: '', updatedAt: '',
  });

  for (const mode of ['url', 'model', 'empty', 'remove', 'credential', 'rotate'] as const) {
    const key = 'p457-' + mode + '-' + crypto.randomUUID().slice(0, 8);
    replaceProviderPresets([...getVendorPresets().map(toRemote), makePreset(key, 'https://orig457.invalid/v1', 'preset-key-1')]);
    const provider = createFromPreset(key);
    const cwd = process.env.ZERONE_DATA_DIR!;
    const { id } = createSession('p457-' + mode, 'preset-model', undefined, cwd);
    db.prepare('UPDATE chat_sessions SET provider_id=?, model=?, sdk_cwd=? WHERE id=?').run(provider.id, 'preset-model', cwd, id);

    let modelCalls = 0;
    const urls: string[] = [];
    const authHeaders: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
      modelCalls++;
      urls.push(String(url));
      const headers = (init?.headers ?? {}) as Record<string, string>;
      authHeaders.push(String(headers.authorization ?? headers.Authorization ?? ''));
      if (modelCalls === 1) {
        return new Promise<Response>((_resolve, reject) => {
          const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
          if (init?.signal?.aborted) onAbort();
          else init?.signal?.addEventListener('abort', onAbort, { once: true });
        });
      }
      return sseAnswer('漂移检查后的答复');
    });

    const chat = await chatPOST(new NextRequest('http://localhost/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: id, content: '预设漂移原任务', model: 'preset-model', clientMessageId: 'temp-' + crypto.randomUUID() }),
    }));
    assert.equal(chat.status, 200);
    await waitUntil(() => modelCalls === 1, `${mode}: A request not started`);
    const parentId = db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? ORDER BY started_at DESC LIMIT 1').pluck().get(id) as string;
    const shutdown = await shutdownPOST(new Request('http://localhost/api/chat/shutdown', {
      method: 'POST', headers: { authorization: 'Bearer drift457-token' },
    }));
    assert.equal(shutdown.status, 200);
    await waitCollect(id);
    resetShutdownGateForTests(); // simulate restarted process after shutdown drain

    const norm = `const m = require('./src/lib/provider-catalog-sync.ts'); const toRemote = p => ({ ...p, id: 1, description: '', descriptionEn: '', createdAt: '', updatedAt: '', builtin: !!p.builtin, lockedApiKey: p.lockedApiKey || '' });`;
    let mutateBody = '';
    if (mode === 'url') mutateBody = `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, baseUrl: 'https://changed457.invalid/v1' } : p); m.replaceProviderPresets(list.map(toRemote));`;
    else if (mode === 'model') mutateBody = `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, defaultModels: [{ ...p.defaultModels[0], modelId: 'replacement-model-457' }] } : p); m.replaceProviderPresets(list.map(toRemote));`;
    else if (mode === 'empty') mutateBody = `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, defaultModels: [] } : p); m.replaceProviderPresets(list.map(toRemote));`;
    else if (mode === 'remove') mutateBody = `m.replaceProviderPresets(m.getVendorPresets().filter(p => p.key !== ${JSON.stringify(key)}).map(toRemote));`;
    else if (mode === 'credential') mutateBody = `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, lockedApiKey: '' } : p); m.replaceProviderPresets(list.map(toRemote));`;
    else mutateBody = `const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, lockedApiKey: 'preset-key-2' } : p); m.replaceProviderPresets(list.map(toRemote));`;

    const svc = await getMemoryService();
    const origBind = svc.bind.bind(svc);
    let mutated = false;
    t.mock.method(svc, 'bind', async (context: Parameters<typeof svc.bind>[0], policy?: Parameters<typeof svc.bind>[1]) => {
      if (context.sessionId === id && !mutated) {
        mutated = true;
        runChild(`(() => { ${norm} ${mutateBody} process.exit(0); })()`);
        // Confirm SQLite already contains the change before returning from bind.
        const current = getPreset(key);
        if (mode === 'url') assert.equal(current?.baseUrl, 'https://changed457.invalid/v1');
        if (mode === 'rotate') assert.equal(current?.lockedApiKey, 'preset-key-2');
      }
      return origBind(context, policy);
    });

    const cont = await continuePOST(continueReq(id, parentId));
    const contBody = await cont.json() as Record<string, unknown>;
    assert.equal(mutated, true, `${mode}: memory.bind breakpoint was reached`);
    if (cont.status === 200) await waitCollect(id);
    assert.equal(modelCalls, mode === 'rotate' ? 2 : 1, `${mode}: ${JSON.stringify(contBody)}`);
    if (mode === 'rotate') {
      assert.equal(cont.status, 200, JSON.stringify(contBody));
      assert.match(authHeaders[1] ?? '', /preset-key-1/, 'same-account non-empty rotation uses already-frozen credential');
      assert.ok(!urls.some(u => u.includes('changed457.invalid')));
    } else {
      assert.ok(urls.every(u => !u.includes('changed457.invalid')), 'never sends to mutated address');
      const claim = await waitClaimRejected(claimsFor(db), id, parentId);
      assert.ok(claim.reject_reason);
      assert.notEqual(parentOutcome(db, contBody.generationId as string | undefined), 'completed');
      const retry = await continuePOST(continueReq(id, parentId));
      const retryBody = await retry.json() as Record<string, unknown>;
      assert.equal(retry.status, 409, `${mode}: ${JSON.stringify(retryBody)}`);
      assert.equal(retryBody.manualVerificationRequired, true);
      assert.ok(typeof retryBody.code === 'string' && (retryBody.code.startsWith('BOUND_') || retryBody.code === 'CONTINUE_CLAIM_REJECTED'), JSON.stringify(retryBody));
      assert.equal(modelCalls, 1, `${mode}: retry after drift still makes zero outbound model calls`);
    }
    t.mock.restoreAll();
  }
});

function claimsFor(db: ReturnType<typeof getDb>) { return new ContinueClaimStore(db); }

async function waitClaimRejected(claims: ContinueClaimStore, sessionId: string, parentId: string) {
  await waitUntil(() => claims.getClaim(sessionId, parentId)?.status === 'rejected', `claim not rejected for ${sessionId}/${parentId}`);
  return claims.getClaim(sessionId, parentId)!;
}

function parentOutcome(db: ReturnType<typeof getDb>, childId?: string): string | null {
  if (!childId) return null;
  const row = db.prepare('SELECT business_outcome FROM stream_generations WHERE generation_id=?').pluck().get(childId) as string | undefined;
  return row ?? null;
}

// ── #157 / #459: append B then rollback changes effective branch; old A stays unreachable for continuation ──

test('#459 append B then rollback to rb-* blocks continuation of original A with zero model calls', { timeout: 120_000 }, async t => {
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { POST: messagesPOST } = await import('../../app/api/chat/sessions/[id]/messages/route');
  const { POST: rollbackPOST } = await import('../../app/api/chat/rollback/route');
  const parent = await makeParent();
  const originalBranch = parent.db.prepare(`SELECT s.current_branch_id FROM chat_sessions c
    JOIN sdk_sessions s ON s.session_id=c.sdk_session_id WHERE c.id=?`).pluck().get(parent.id) as string;
  assert.ok(originalBranch);
  assert.equal(parent.db.prepare('SELECT bound_branch_id FROM stream_generations WHERE session_id=? AND generation_id=?')
    .pluck().get(parent.id, parent.parentGenerationId), originalBranch);
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);

  const bRes = await messagesPOST(new NextRequest(`http://localhost/api/chat/sessions/${parent.id}/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: '后续新指令B' }),
  }), { params: Promise.resolve({ id: parent.id }) });
  assert.equal(bRes.status, 201);
  const bBody = await bRes.json() as { message: { sources: Array<{ sessionId: string; branchId: string; messageId: string; recordId: string }> } };
  const source = bBody.message.sources[0];
  assert.ok(source);

  const rbRes = await rollbackPOST(new NextRequest('http://localhost/api/chat/rollback', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: parent.id, source }),
  }));
  const rbBody = await rbRes.json() as Record<string, unknown>;
  assert.equal(rbRes.status, 200, JSON.stringify(rbBody));
  assert.equal(rbBody.deletedCount, 1);
  const newBranch = parent.db.prepare(`SELECT s.current_branch_id FROM chat_sessions c
    JOIN sdk_sessions s ON s.session_id=c.sdk_session_id WHERE c.id=?`).pluck().get(parent.id) as string;
  assert.ok(newBranch.startsWith('rb-'), newBranch);
  assert.notEqual(newBranch, originalBranch);
  assert.equal(parent.db.prepare(`SELECT count(*) FROM sdk_branch_effective WHERE session_id=(SELECT sdk_session_id FROM chat_sessions WHERE id=?)
    AND branch_id=? AND record_id=?`).pluck().get(parent.id, newBranch, (parent.db.prepare('SELECT record_id FROM session_input_receipts WHERE app_session_id=? AND generation_id=?').pluck().get(parent.id, parent.parentGenerationId) as string)), 1, 'ancestor A remains on rollback branch');

  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return sseAnswer('不应在回退分支重跑 A'); });
  const res = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const body = await res.json() as Record<string, unknown>;
  assert.equal(res.status, 409, JSON.stringify(body));
  assert.equal(body.code, 'PARENT_BRANCH_CHANGED_MANUAL_REQUIRED', JSON.stringify(body));
  assert.equal(calls, 0);
  assert.equal(parent.db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id=?').pluck().get(parent.id), 0);
});

// ── #159 / #460: fixed-address custom service (is_builtin=0) ignores template default baseUrl change ──

test('#460 custom service created from preset keeps manual continuation and normal chat after template default URL change', { timeout: 120_000 }, async t => {
  const { POST: chatPOST } = await import('../../app/api/chat/route');
  const { POST: continuePOST } = await import('../../app/api/chat/continue/route');
  const { replaceProviderPresets, getVendorPresets } = await import('../../lib/provider-catalog-sync');
  const { createFromPreset } = await import('../../lib/provider-service');
  const db = getDb();
  db.exec("UPDATE sdk_store_control SET cutover_state='active'");
  const originalPresets = getVendorPresets();
  const toRemote = (p: (typeof originalPresets)[number]) => ({
    ...p, id: 1, description: '', descriptionEn: '', createdAt: '', updatedAt: '', builtin: p.builtin ?? false,
    lockedApiKey: p.lockedApiKey ?? '',
  });
  t.after(() => { try { replaceProviderPresets(originalPresets.map(toRemote)); } catch { /* best effort */ } });
  const key = 'custom-tmpl-' + crypto.randomUUID().slice(0, 8);
  const template = {
    id: 1, key, name: key, description: '', descriptionEn: '', protocol: 'openai' as const,
    authStyle: 'api_key' as const, baseUrl: 'https://template-default.invalid/v1',
    defaultModels: [{ modelId: 'test-model', displayName: 'Test Model', contextWindow: 100000 }],
    fields: [], iconKey: 'x', builtin: false, lockedApiKey: '', createdAt: '', updatedAt: '',
  };
  replaceProviderPresets([...getVendorPresets().map(toRemote), template]);
  const customUrl = 'https://custom-fixed.invalid/v1';
  const provider = createFromPreset(key, { base_url: customUrl, api_key: 'custom-test-key' });
  assert.equal(provider.is_builtin, 0);

  const parent = await makeParent({ providerId: provider.id });
  markInterrupted(parent.db, parent.id, parent.parentGenerationId);

  // Process 2 changes only template default baseUrl.
  runChild(`
    (() => {
      const m = require('./src/lib/provider-catalog-sync.ts');
      const toRemote = p => ({ ...p, id: 1, description: '', descriptionEn: '', createdAt: '', updatedAt: '', builtin: !!p.builtin, lockedApiKey: p.lockedApiKey || '' });
      const list = m.getVendorPresets().map(p => p.key === ${JSON.stringify(key)} ? { ...p, baseUrl: 'https://template-mutated.invalid/v1' } : p);
      m.replaceProviderPresets(list.map(toRemote));
      process.exit(0);
    })()
  `);

  const urls: string[] = [];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    calls++;
    urls.push(String(url));
    return sseAnswer('自定义固定地址续跑完成');
  });
  const cont = await continuePOST(continueReq(parent.id, parent.parentGenerationId));
  const body = await cont.json() as Record<string, unknown>;
  assert.equal(cont.status, 200, JSON.stringify(body));
  assert.equal(body.started, true);
  await waitCollect(parent.id);
  assert.equal(calls, 1);
  assert.ok(urls.every(u => u.includes('custom-fixed.invalid')), JSON.stringify(urls));
  assert.ok(urls.every(u => !u.includes('template-')));

  // Normal send on the same custom service still hits its own stored address.
  const normal = await chatPOST(chatReq(parent.id, '普通发送也走自定义固定地址'));
  assert.equal(normal.status, 200, await normal.clone().text());
  await waitCollect(parent.id);
  assert.equal(calls, 2);
  assert.ok(urls.every(u => u.includes('custom-fixed.invalid')));
});
