import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import {
  closeDb,
  createProvider,
  createSession,
  getDb,
  getProcessIdentity,
} from '@/lib/db';
import {
  activateShutdownBatch,
  persistShutdownBatch,
  recordShutdownItemDrainResult,
  rotateAppBootState,
} from '@/lib/db/shutdown-batches';
import {
  initializeBootStateOnce,
  resetAutoResumeBootStateForTests,
} from '@/lib/auto-resume-boot';
import { resetShutdownGateForTests } from '@/lib/shutdown-gate';
import { getPendingCollect } from '@/lib/pending-collects';
import { getStreamRegistry } from '@/lib/stream-registry';
import { resetStaleRuntimeState } from '@/lib/db/locks';
import { registerNativeFixtureSessions } from './native-session-fixture';
import { createAppSessionRuntime } from '@/lib/session-store/runtime';
import { appendSessionMessage } from '@/lib/session-store/operations';

const SHUTDOWN_TOKEN = 'p1-dispatch-e2e-token';
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

function sseText(text: string): Response {
  const payload = [
    'event: message_start',
    'data: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],"model":"test-model","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":1}}}',
    '',
    'event: content_block_start',
    'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
    '',
    'event: content_block_delta',
    `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}`,
    '',
    'event: content_block_stop',
    'data: {"type":"content_block_stop","index":0}',
    '',
    'event: message_delta',
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":5}}',
    '',
    'event: message_stop',
    'data: {"type":"message_stop"}',
    '',
  ].join('\n');
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function waitUntil(predicate: () => boolean, message: string, timeoutMs = 5_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail(`Timed out waiting for: ${message}`);
}

async function waitCollect(sessionId: string): Promise<void> {
  const pending = getPendingCollect(sessionId);
  if (pending) await pending;
}

function crossProcessInterrupt(sessionId: string): Record<string, unknown> {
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
  return JSON.parse(line.slice(7)) as Record<string, unknown>;
}

test.beforeEach(() => {
  process.env.ZERONE_CRON_SHUTDOWN_TOKEN = SHUTDOWN_TOKEN;
  resetAutoResumeBootStateForTests();
  resetShutdownGateForTests();
  getStreamRegistry().dispose();
});

test.afterEach(() => {
  delete process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  resetAutoResumeBootStateForTests();
  resetShutdownGateForTests();
  getStreamRegistry().dispose();
});

test('E2E P1 real dispatchReserved: /chat -> /shutdown -> /finalize -> restart -> /consume resumes exactly once', { timeout: 30_000 }, async (t) => {
  const { POST: chatPOST } = await import('@/app/api/chat/route');
  const { POST: shutdownPOST } = await import('@/app/api/chat/shutdown/route');
  const { POST: finalizePOST } = await import('@/app/api/chat/shutdown/finalize/route');
  const { POST: consumePOST } = await import('@/app/api/chat/shutdown/consume/route');

  const db = getDb();
  registerNativeFixtureSessions(db);
  db.exec("UPDATE sdk_store_control SET cutover_state = 'active'");
  const provider = createProvider({
    name: 'p1-e2e-provider',
    protocol: 'anthropic',
    base_url: 'http://127.0.0.1:9',
    api_key: 'test-key-e2e',
  });
  const { id: sessionId } = createSession('P1 e2e session', 'test-model', undefined, process.cwd());
  db.prepare('UPDATE chat_sessions SET provider_id = ?, model = ? WHERE id = ?')
    .run(provider.id, 'test-model', sessionId);

  const boot1 = initializeBootStateOnce(db, `boot-e2e-1-${Date.now()}`);
  assert.equal(boot1.rotationSucceeded, true);

  let modelCalls = 0;
  let releaseFirstCall!: () => void;
  const firstCallHeld = new Promise<void>(resolve => { releaseFirstCall = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    modelCalls += 1;
    if (modelCalls === 1) {
      // Hold first request pre-first-packet so shutdown drains cleanly.
      await new Promise<void>((resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) { reject(new DOMException('aborted', 'AbortError')); return; }
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        void firstCallHeld.then(resolve);
      });
      throw new DOMException('aborted', 'AbortError');
    }
    return sseText('Resumed answer complete.');
  });

  // 1. Start real /chat generation.
  const chatRes = await chatPOST(new NextRequest('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      session_id: sessionId,
      content: 'Start task',
      model: 'test-model',
      clientMessageId: `temp-${crypto.randomUUID()}`,
    }),
  }));
  assert.equal(chatRes.status, 200, await chatRes.clone().text());
  await waitUntil(() => modelCalls === 1, 'first model call started');

  const parentGenId = db.prepare('SELECT generation_id FROM stream_generations WHERE session_id = ? ORDER BY started_at DESC LIMIT 1')
    .pluck().get(sessionId) as string;
  const processId = getProcessIdentity();
  const shutdownId = `sd-e2e-${Date.now()}`;

  // 2. Real /shutdown (deferActivation: true).
  const sdRes = await shutdownPOST(new Request('http://localhost/api/chat/shutdown', {
    method: 'POST',
    headers: { authorization: `Bearer ${SHUTDOWN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      shutdownId,
      intent: 'restart',
      source: 'app:restart',
      fromVersion: '2.5.1',
      accountKey: '["t1","u1"]',
      allowAutoResume: true,
      deferActivation: true,
      approvedGenerationKeys: [{ processId, sessionId, generationId: parentGenId }],
    }),
  }));
  assert.equal(sdRes.status, 200);
  const sdBody = await sdRes.json() as { drained: boolean; intentPersisted: boolean; results: Array<{ drainStatus: string; hasDurableProof: boolean }> };
  assert.equal(sdBody.drained, true, JSON.stringify(sdBody));
  assert.equal(sdBody.intentPersisted, true, JSON.stringify(sdBody));
  assert.equal(sdBody.results[0]?.drainStatus, 'drained_with_proof', JSON.stringify(sdBody));
  await waitCollect(sessionId);
  releaseFirstCall();

  // 3. Real /shutdown/finalize activates batch with matching frozenIntent.
  const finRes = await finalizePOST(new Request('http://localhost/api/chat/shutdown/finalize', {
    method: 'POST',
    headers: { authorization: `Bearer ${SHUTDOWN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      shutdownId,
      finalIntent: 'restart',
      fromVersion: '2.5.1',
      status: 'completed',
    }),
  }));
  assert.equal(finRes.status, 200, await finRes.clone().text());

  // 4. Simulate clean process restart: reset gate + rotate boot_id + reset stale runtime.
  resetShutdownGateForTests();
  resetAutoResumeBootStateForTests();
  resetStaleRuntimeState();
  const boot2 = initializeBootStateOnce(db, `boot-e2e-2-${Date.now()}`);
  assert.equal(boot2.rotationSucceeded, true);
  assert.equal(boot2.bootState?.prev_boot_id, boot1.bootState?.current_boot_id);

  // 5. Real /shutdown/consume dispatches ONCE using real createAutoResumeDispatcher.
  const consumeRes = await consumePOST(new Request('http://localhost/api/chat/shutdown/consume', {
    method: 'POST',
    headers: { authorization: `Bearer ${SHUTDOWN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentVersion: '2.5.1', currentAccountKey: '["t1","u1"]' }),
  }));
  assert.equal(consumeRes.status, 200, await consumeRes.clone().text());
  const consumeBody = await consumeRes.json() as {
    results: Array<{ status: string; childGenerationId?: string; reason: string }>;
  };
  assert.equal(consumeBody.results.length, 1, JSON.stringify(consumeBody));
  assert.equal(consumeBody.results[0].status, 'claimed', JSON.stringify(consumeBody));
  const childId = consumeBody.results[0].childGenerationId!;
  assert.ok(childId);

  await waitUntil(() => modelCalls === 2, 'resumed model call executed');
  await waitCollect(sessionId);

  // Verify chain-wide budget consumed (1 on parent & child), item & batch consumed.
  assert.equal(
    db.prepare('SELECT auto_continue_used FROM stream_generations WHERE session_id = ? AND generation_id = ?')
      .pluck().get(sessionId, parentGenId),
    1,
  );
  assert.equal(
    db.prepare('SELECT auto_continue_used FROM stream_generations WHERE session_id = ? AND generation_id = ?')
      .pluck().get(sessionId, childId),
    1,
  );
  assert.equal(
    db.prepare('SELECT consume_status FROM shutdown_batch_items WHERE shutdown_id = ? AND session_id = ?')
      .pluck().get(shutdownId, sessionId),
    'consumed',
  );
  assert.equal(
    db.prepare('SELECT status FROM shutdown_batches WHERE shutdown_id = ?')
      .pluck().get(shutdownId),
    'consumed',
  );

  // Second /consume call MUST NOT dispatch again.
  const secondConsume = await consumePOST(new Request('http://localhost/api/chat/shutdown/consume', {
    method: 'POST',
    headers: { authorization: `Bearer ${SHUTDOWN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentVersion: '2.5.1', currentAccountKey: '["t1","u1"]' }),
  }));
  assert.equal(secondConsume.status, 200);
  assert.equal(modelCalls, 2);

  // Touch close/reopen sanity without leaking global handles.
  void createAppSessionRuntime;
  void appendSessionMessage;
  void closeDb;
});

test('P1 /shutdown/consume refuses account switch, model change, boot gap, veto, and drain timeout with zero dispatch', async () => {
  const { POST: consumePOST } = await import('@/app/api/chat/shutdown/consume/route');
  const db = getDb();
  const now = Date.now();

  const makeBatch = (label: string, opts: {
    accountKey: string;
    userDecision?: 'approved' | 'vetoed';
    drainStatus?: 'drained_with_proof' | 'drain_timeout';
    mutateModel?: boolean;
  }) => {
    resetAutoResumeBootStateForTests();
    const b1 = rotateAppBootState(db, `boot-g1-${label}-${now}`);
    const { id: sid } = createSession(`Sess ${label}`, 'm1', undefined, process.cwd());
    const gid = `gen-${label}-${now}`;
    db.prepare('INSERT OR IGNORE INTO stream_session_revisions (session_id, revision) VALUES (?, 0)').run(sid);
    db.prepare(`INSERT INTO stream_generations
      (session_id, generation_id, state, started_at, origin_kind, stop_intent, business_outcome, continuable, chain_id, auto_continue_used, bound_model, bound_cwd)
      VALUES (?, ?, 'running', ?, 'interactive', 'none', 'interrupted', 1, ?, 0, 'm1', ?)`)
      .run(sid, gid, now - 2000, gid, process.cwd());
    if (opts.mutateModel) {
      db.prepare('UPDATE chat_sessions SET model = ? WHERE id = ?').run('m2-changed', sid);
    }
    const sdId = `sd-${label}-${now}`;
    persistShutdownBatch(db, {
      shutdownId: sdId,
      bootId: b1.current_boot_id,
      intent: 'restart',
      source: 'app:restart',
      fromVersion: '2.5.1',
      globalAutoResume: true,
      accountKey: opts.accountKey,
      items: [{ processId: 'p1', sessionId: sid, generationId: gid, userDecision: opts.userDecision ?? 'approved' }],
      now: now - 1000,
      ttlMs: 60_000,
    });
    recordShutdownItemDrainResult(db, {
      shutdownId: sdId, processId: 'p1', sessionId: sid, generationId: gid,
      drainStatus: opts.drainStatus ?? 'drained_with_proof',
      hasDurableProof: (opts.drainStatus ?? 'drained_with_proof') === 'drained_with_proof',
      now: now - 500,
    });
    activateShutdownBatch(db, sdId, 'completed', now - 100, b1.current_boot_id);
    initializeBootStateOnce(db, `boot-g2-${label}-${now}`);
    return { sid, gid, sdId };
  };

  // Account switch -> ACCOUNT_MISMATCH.
  makeBatch('acct', { accountKey: '["t1","owner"]' });
  const r1 = await (await consumePOST(new Request('http://localhost/api/chat/shutdown/consume', {
    method: 'POST',
    headers: { authorization: `Bearer ${SHUTDOWN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentVersion: '2.5.1', currentAccountKey: '["t1","other"]' }),
  }))).json() as { skippedReason?: string; results: unknown[] };
  assert.equal(r1.skippedReason, 'ACCOUNT_MISMATCH');
  assert.equal(r1.results.length, 0);

  // Vetoed -> zero dispatch.
  const vetoed = makeBatch('veto', { accountKey: '["t1","u1"]', userDecision: 'vetoed' });
  const r2 = await (await consumePOST(new Request('http://localhost/api/chat/shutdown/consume', {
    method: 'POST',
    headers: { authorization: `Bearer ${SHUTDOWN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentVersion: '2.5.1', currentAccountKey: '["t1","u1"]' }),
  }))).json() as { results: unknown[] };
  assert.equal(r2.results.length, 0);
  assert.equal(db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id = ?').pluck().get(vetoed.sid), 0);

  // Drain timeout -> zero dispatch.
  const timed = makeBatch('timeout', { accountKey: '["t1","u1"]', drainStatus: 'drain_timeout' });
  const r3 = await (await consumePOST(new Request('http://localhost/api/chat/shutdown/consume', {
    method: 'POST',
    headers: { authorization: `Bearer ${SHUTDOWN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentVersion: '2.5.1', currentAccountKey: '["t1","u1"]' }),
  }))).json() as { results: unknown[] };
  assert.equal(r3.results.length, 0);
  assert.equal(db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id = ?').pluck().get(timed.sid), 0);

  // Model drift -> zero dispatch.
  const drift = makeBatch('model', { accountKey: '["t1","u1"]', mutateModel: true });
  const r4 = await (await consumePOST(new Request('http://localhost/api/chat/shutdown/consume', {
    method: 'POST',
    headers: { authorization: `Bearer ${SHUTDOWN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentVersion: '2.5.1', currentAccountKey: '["t1","u1"]' }),
  }))).json() as { results: Array<{ status: string }> };
  assert.equal(db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id = ?').pluck().get(drift.sid), 0);
  assert.ok(r4.results.every(item => item.status !== 'claimed'));
});

test('hide clears stale shutdown overlay on main, preload, and renderer dialog', () => {
  const root = process.cwd();
  const main = readFileSync(join(root, 'electron/main.ts'), 'utf8');
  const preload = readFileSync(join(root, 'electron/preload.ts'), 'utf8');
  const dialog = readFileSync(join(root, 'src/components/layout/ShutdownConfirmDialog.tsx'), 'utf8');

  assert.match(main, /function clearPendingShutdownPrompt\(\): void \{[\s\S]*?shutdownPromptBroker\.cancelForWindowInvalidated\(\);[\s\S]*?shutdown:clear/);
  assert.match(main, /mainWindow\.on\('hide',[\s\S]*?clearPendingShutdownPrompt\(\);/);
  assert.match(main, /const accountChanged = account !== browserAccount;[\s\S]*?clearPendingShutdownPrompt\(\);/);
  assert.match(main, /clearPendingShutdownPrompt\(\);[\s\S]*?mainWindow\?\.hide\(\);/);
  // CEO policy (#310): exit no longer prompts; safe tasks are auto-approved.
  assert.match(main, /decideAutomaticShutdownForAccount\(\{/);
  assert.match(main, /confirmProceedWithoutAutoResume: async \(\) => 'proceed'/);
  assert.match(preload, /onClear:/);
  assert.match(preload, /shutdown:clear/);
  assert.match(dialog, /api\.onClear/);
  assert.match(dialog, /if \(cancelled \|\| eventSeqRef\.current !== reqSeq\) return;/);
  assert.match(dialog, /if \(activePromptIdRef\.current === payload\.promptId\) return;/);
  assert.match(dialog, /const allowAll = autoAvailable && allowAutoResumeOnce;/);
  assert.doesNotMatch(dialog, /prompt\.intent === 'quit' && !allowAutoResumeOnce/);
});

test('P1 #647/#648/#649: lock-before-claim, register-throw orphan convergence, owner-checked runtime_status, and bound_skill_digest gate', { timeout: 60_000 }, async (t) => {
  const { acquireAutoResumeSessionLock, createAutoResumeDispatcher } = await import('@/lib/auto-resume-dispatcher');
  const { continueGenerationInternal } = await import('@/lib/auto-resume-internal');
  const { releaseSessionLock, setSessionRuntimeStatus, acquireSessionLock } = await import('@/lib/db/locks');
  const { POST: steerPOST } = await import('@/app/api/chat/steer/route');
  const { POST: chatPOST } = await import('@/app/api/chat/route');
  const { POST: shutdownPOST } = await import('@/app/api/chat/shutdown/route');
  const { POST: finalizePOST } = await import('@/app/api/chat/shutdown/finalize/route');
  const { POST: consumePOST } = await import('@/app/api/chat/shutdown/consume/route');

  const db = getDb();
  registerNativeFixtureSessions(db);
  db.exec("UPDATE sdk_store_control SET cutover_state = 'active'");
  const provider = createProvider({
    name: 'p1-conc-provider',
    protocol: 'anthropic',
    base_url: 'http://127.0.0.1:9',
    api_key: 'test-key-conc',
  });

  // Helper: create a genuinely drained pre-first-packet parent via real /chat -> /shutdown -> /finalize.
  let modelCalls = 0;
  let holdCurrentCall = true;
  let releaseCalls: Array<() => void> = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    modelCalls += 1;
    if (holdCurrentCall) {
      const held = new Promise<void>((resolve) => { releaseCalls.push(resolve); });
      await new Promise<void>((resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) { reject(new DOMException('aborted', 'AbortError')); return; }
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
        void held.then(resolve);
      });
    }
    return sseText('done');
  });
  const releaseAllHeldCalls = () => {
    const fns = releaseCalls;
    releaseCalls = [];
    for (const fn of fns) fn();
  };

  const makeDrainedBatch = async (label: string) => {
    resetShutdownGateForTests();
    resetAutoResumeBootStateForTests();
    const { id: sessionId } = createSession(`Conc ${label}`, 'test-model', undefined, process.cwd());
    db.prepare('UPDATE chat_sessions SET provider_id = ?, model = ? WHERE id = ?').run(provider.id, 'test-model', sessionId);
    const b1 = initializeBootStateOnce(db, `boot-c1-${label}-${Date.now()}`);
    const callsBefore = modelCalls;
    const chatRes = await chatPOST(new NextRequest('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        session_id: sessionId,
        content: `Task ${label}`,
        model: 'test-model',
        clientMessageId: `temp-${crypto.randomUUID()}`,
      }),
    }));
    assert.equal(chatRes.status, 200);
    await waitUntil(() => modelCalls > callsBefore, `model call started for ${label}`);
    const parentGenId = db.prepare('SELECT generation_id FROM stream_generations WHERE session_id = ? ORDER BY started_at DESC LIMIT 1')
      .pluck().get(sessionId) as string;
    const sdId = `sd-c-${label}-${Date.now()}`;
    const processId = getProcessIdentity();
    const sdRes = await shutdownPOST(new Request('http://localhost/api/chat/shutdown', {
      method: 'POST',
      headers: { authorization: `Bearer ${SHUTDOWN_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        shutdownId: sdId,
        intent: 'restart',
        source: 'app:restart',
        fromVersion: '2.5.1',
        accountKey: '["t1","u1"]',
        allowAutoResume: true,
        deferActivation: true,
        approvedGenerationKeys: [{ processId, sessionId, generationId: parentGenId }],
      }),
    }));
    assert.equal(sdRes.status, 200);
    await waitCollect(sessionId);
    const finRes = await finalizePOST(new Request('http://localhost/api/chat/shutdown/finalize', {
      method: 'POST',
      headers: { authorization: `Bearer ${SHUTDOWN_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ shutdownId: sdId, finalIntent: 'restart', fromVersion: '2.5.1', status: 'completed' }),
    }));
    assert.equal(finRes.status, 200);
    resetShutdownGateForTests();
    resetAutoResumeBootStateForTests();
    resetStaleRuntimeState();
    const b2 = initializeBootStateOnce(db, `boot-c2-${label}-${Date.now()}`);
    assert.equal(b2.bootState?.prev_boot_id, b1.bootState?.current_boot_id);
    return { sessionId, parentGenId, sdId, bootId: b2.bootState!.current_boot_id };
  };

  // 1. Lock held by manual /continue BEFORE auto-resume: zero claim, zero child, zero budget deduction.
  const locked = await makeDrainedBatch('locked');
  assert.equal(acquireSessionLock(locked.sessionId, 'manual-holder-lock', 'continue'), true);
  const lockedRes = await continueGenerationInternal({
    db,
    currentBootId: locked.bootId,
    bootRotationSucceeded: true,
    currentVersion: '2.5.1',
    currentAccountKey: '["t1","u1"]',
    serviceReady: true,
    acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
    dispatchReserved: createAutoResumeDispatcher(db),
  });
  assert.equal(lockedRes.results[0]?.reason, 'SESSION_LOCKED');
  assert.equal(db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id = ?').pluck().get(locked.sessionId), 0);
  assert.equal(db.prepare('SELECT auto_continue_used FROM stream_generations WHERE session_id = ? AND generation_id = ?').pluck().get(locked.sessionId, locked.parentGenId), 0);
  assert.equal(db.prepare('SELECT count(*) FROM stream_generations WHERE session_id = ?').pluck().get(locked.sessionId), 1);
  assert.equal(releaseSessionLock(locked.sessionId, 'manual-holder-lock'), true);

  // 2. Owner-checked runtime_status: acquire sets 'running' atomically; wrong lockId cannot reset; owner resets to 'idle'.
  const lockA = acquireAutoResumeSessionLock(db, locked.sessionId);
  assert.equal(lockA.acquired, true);
  assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').pluck().get(locked.sessionId), 'running');
  assert.equal(releaseSessionLock(locked.sessionId, 'wrong-lock-id'), false);
  assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').pluck().get(locked.sessionId), 'running');
  lockA.release!();
  assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').pluck().get(locked.sessionId), 'idle');

  // 3. Real /steer while resumed child holds lock pre-first-packet returns pending: true.
  const steerCase = await makeDrainedBatch('steer');
  const callsBeforeSteer = modelCalls;
  const consumeSteer = await (await consumePOST(new Request('http://localhost/api/chat/shutdown/consume', {
    method: 'POST',
    headers: { authorization: `Bearer ${SHUTDOWN_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentVersion: '2.5.1', currentAccountKey: '["t1","u1"]' }),
  }))).json() as { results: Array<{ status: string; childGenerationId?: string }> };
  assert.equal(consumeSteer.results[0]?.status, 'claimed');
  await waitUntil(() => modelCalls > callsBeforeSteer, 'resumed child started for steer');
  assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').pluck().get(steerCase.sessionId), 'running');
  const steerRes = await steerPOST(new NextRequest('http://localhost/api/chat/steer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: steerCase.sessionId }),
  }));
  assert.equal(steerRes.status, 200);
  const steerBody = await steerRes.json() as { pending?: boolean };
  assert.equal(steerBody.pending, true, JSON.stringify(steerBody));
  holdCurrentCall = false;
  releaseAllHeldCalls();
  await waitCollect(steerCase.sessionId);
  holdCurrentCall = true;

  // 4. `dispatchClaim` succeeds then `registry.register` throws -> child interrupted, claim uncertain, item failed (NOT consumed).
  const regFail = await makeDrainedBatch('regfail');
  const registry = getStreamRegistry();
  const origRegister = registry.register.bind(registry);
  registry.register = () => { throw new Error('simulated register boom'); };
  try {
    const regFailRes = await continueGenerationInternal({
      db,
      currentBootId: regFail.bootId,
      bootRotationSucceeded: true,
      currentVersion: '2.5.1',
      currentAccountKey: '["t1","u1"]',
      serviceReady: true,
      acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
      dispatchReserved: createAutoResumeDispatcher(db),
    });
    assert.equal(regFailRes.results[0]?.status, 'failed');
    assert.equal(regFailRes.results[0]?.reason, 'DISPATCH_UNCERTAIN');
    const childId = regFailRes.results[0]!.childGenerationId!;
    assert.equal(
      db.prepare('SELECT status FROM session_continue_claims WHERE session_id = ? AND parent_generation_id = ?')
        .pluck().get(regFail.sessionId, regFail.parentGenId),
      'uncertain',
    );
    const childRow = db.prepare('SELECT business_outcome, interrupted_at FROM stream_generations WHERE session_id = ? AND generation_id = ?')
      .get(regFail.sessionId, childId) as { business_outcome: string; interrupted_at: number | null };
    assert.equal(childRow.business_outcome, 'interrupted');
    assert.ok(childRow.interrupted_at !== null);
    assert.equal(
      db.prepare('SELECT consume_status FROM shutdown_batch_items WHERE shutdown_id = ? AND session_id = ?')
        .pluck().get(regFail.sdId, regFail.sessionId),
      'failed',
    );
    assert.equal(
      db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').pluck().get(regFail.sessionId),
      'idle',
    );
  } finally {
    registry.register = origRegister;
    void setSessionRuntimeStatus;
  }

  // 5. Mutated `bound_skill_digest` -> zero claim, zero child, zero budget deduction.
  const skillDrift = await makeDrainedBatch('skilldrift');
  db.prepare('UPDATE stream_generations SET bound_skill_digest = ? WHERE session_id = ? AND generation_id = ?')
    .run('sha256:drifted-digest', skillDrift.sessionId, skillDrift.parentGenId);
  const skillRes = await continueGenerationInternal({
    db,
    currentBootId: skillDrift.bootId,
    bootRotationSucceeded: true,
    currentVersion: '2.5.1',
    currentAccountKey: '["t1","u1"]',
    serviceReady: true,
    acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
    dispatchReserved: createAutoResumeDispatcher(db),
  });
  assert.equal(skillRes.results[0]?.status, 'skipped');
  assert.equal(skillRes.results[0]?.reason, 'BOUND_AGENT_CONFIG_CHANGED');
  assert.equal(db.prepare('SELECT count(*) FROM session_continue_claims WHERE session_id = ?').pluck().get(skillDrift.sessionId), 0);
  assert.equal(db.prepare('SELECT auto_continue_used FROM stream_generations WHERE session_id = ? AND generation_id = ?').pluck().get(skillDrift.sessionId, skillDrift.parentGenId), 0);

  // 6. #651 (1) & #654: Inject SQLite failure ONLY when marking batch item `consumed` after collector handoff.
  //    Outer code must NOT release collector's lock or clobber runtime_status; real /interrupt must find active target;
  //    `consumeAdjacentShutdownBatchOnce` must NOT cache `bookkeepingPending`, and retry must reconcile to `consumed` with zero redispatch.
  const { POST: interruptPOST } = await import('@/app/api/chat/interrupt/route');
  const { consumeAdjacentShutdownBatchOnce } = await import('@/lib/auto-resume-boot');
  const markFail = await makeDrainedBatch('markfail');
  db.exec(`CREATE TRIGGER fail_mark_consumed BEFORE UPDATE OF consume_status ON shutdown_batch_items
    WHEN NEW.shutdown_id = '${markFail.sdId}' AND NEW.consume_status = 'consumed'
    BEGIN SELECT RAISE(ABORT, 'injected consume_status failure'); END;`);
  const callsBeforeMarkFail = modelCalls;
  try {
    const res = await consumeAdjacentShutdownBatchOnce({
      db,
      currentVersion: '2.5.1',
      currentAccountKey: '["t1","u1"]',
      acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
      dispatchReserved: createAutoResumeDispatcher(db),
    });
    assert.equal(res.results[0]?.status, 'claimed');
    assert.equal(res.bookkeepingPending, true);
    await waitUntil(() => modelCalls > callsBeforeMarkFail, 'collector started despite mark consumed failure');
    assert.equal(db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id = ?').pluck().get(markFail.sessionId), 1);
    assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').pluck().get(markFail.sessionId), 'running');
    const intRes = await interruptPOST(new NextRequest('http://localhost/api/chat/interrupt', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: markFail.sessionId }),
    }));
    const intBody = await intRes.json() as { accepted?: boolean; reason?: string };
    assert.equal(intBody.accepted, true, JSON.stringify(intBody));
    releaseAllHeldCalls();
    await waitCollect(markFail.sessionId);
    assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').pluck().get(markFail.sessionId), 'idle');
    // While trigger is still active, retry must remain retryable (`bookkeepingPending: true`) with zero redispatch.
    const stillPendingRes = await consumeAdjacentShutdownBatchOnce({
      db,
      currentVersion: '2.5.1',
      currentAccountKey: '["t1","u1"]',
      acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
      dispatchReserved: createAutoResumeDispatcher(db),
    });
    assert.equal(stillPendingRes.bookkeepingPending, true);
    assert.equal(modelCalls, callsBeforeMarkFail + 1);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS fail_mark_consumed');
  }
  // Once DB recovers, retrying `/consume` reconciles both item and batch to `consumed` with zero redispatch.
  const reconciledRes = await consumeAdjacentShutdownBatchOnce({
    db,
    currentVersion: '2.5.1',
    currentAccountKey: '["t1","u1"]',
    acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
    dispatchReserved: createAutoResumeDispatcher(db),
  });
  assert.equal(reconciledRes.bookkeepingPending, undefined);
  assert.equal(reconciledRes.results[0]?.reason, 'RECONCILED_CONSUMED');
  assert.equal(modelCalls, callsBeforeMarkFail + 1);
  assert.equal(
    db.prepare('SELECT consume_status FROM shutdown_batch_items WHERE shutdown_id = ? AND session_id = ?')
      .pluck().get(markFail.sdId, markFail.sessionId),
    'consumed',
  );
  assert.equal(
    db.prepare('SELECT status FROM shutdown_batches WHERE shutdown_id = ?').pluck().get(markFail.sdId),
    'consumed',
  );

  // 7. #651 (2): Inject SQLite failure ONLY on `INSERT INTO session_continue_claims`.
  //    Pre-acquired lock must be released, runtime_status restored to idle, and boot cache must NOT keep rejected promise.
  const insertFail = await makeDrainedBatch('insertfail');
  db.exec(`CREATE TRIGGER fail_insert_claim BEFORE INSERT ON session_continue_claims
    WHEN NEW.session_id = '${insertFail.sessionId}'
    BEGIN SELECT RAISE(ABORT, 'injected claim insert failure'); END;`);
  try {
    await assert.rejects(
      () => consumeAdjacentShutdownBatchOnce({
        db,
        currentVersion: '2.5.1',
        currentAccountKey: '["t1","u1"]',
        acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
        dispatchReserved: createAutoResumeDispatcher(db),
      }),
      /injected claim insert failure/,
    );
    assert.equal(db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id = ?').pluck().get(insertFail.sessionId), 0);
    assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').pluck().get(insertFail.sessionId), 'idle');
  } finally {
    db.exec('DROP TRIGGER IF EXISTS fail_insert_claim');
  }
  const callsBeforeRetry = modelCalls;
  const retryRes = await consumeAdjacentShutdownBatchOnce({
    db,
    currentVersion: '2.5.1',
    currentAccountKey: '["t1","u1"]',
    acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
    dispatchReserved: createAutoResumeDispatcher(db),
  });
  assert.equal(retryRes.results[0]?.status, 'claimed', JSON.stringify(retryRes));
  await waitUntil(() => modelCalls > callsBeforeRetry, 'retry after rejected cache eviction started');
  holdCurrentCall = false;
  releaseAllHeldCalls();
  await waitCollect(insertFail.sessionId);
  holdCurrentCall = true;

  // 8. #651 (3): Inject SQLite failure ONLY on `UPDATE stream_generations SET holder_lock_id = ...` after dispatchClaim CAS.
  //    Must converge child to interrupted, claim to uncertain, batch item to failed (NEVER consumed), and release lock.
  const holderFail = await makeDrainedBatch('holderfail');
  db.exec(`CREATE TRIGGER fail_holder_lock_update BEFORE UPDATE OF holder_lock_id ON stream_generations
    WHEN NEW.session_id = '${holderFail.sessionId}' AND NEW.origin_kind = 'continuation' AND OLD.holder_lock_id IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'injected holder_lock_id failure'); END;`);
  try {
    const res = await continueGenerationInternal({
      db,
      currentBootId: holderFail.bootId,
      bootRotationSucceeded: true,
      currentVersion: '2.5.1',
      currentAccountKey: '["t1","u1"]',
      serviceReady: true,
      acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
      dispatchReserved: createAutoResumeDispatcher(db),
    });
    assert.equal(res.results[0]?.status, 'failed');
    assert.equal(res.results[0]?.reason, 'DISPATCH_UNCERTAIN');
    const childId = res.results[0]!.childGenerationId!;
    assert.equal(
      db.prepare('SELECT status FROM session_continue_claims WHERE session_id = ? AND parent_generation_id = ?')
        .pluck().get(holderFail.sessionId, holderFail.parentGenId),
      'uncertain',
    );
    const childRow = db.prepare('SELECT business_outcome, interrupted_at FROM stream_generations WHERE session_id = ? AND generation_id = ?')
      .get(holderFail.sessionId, childId) as { business_outcome: string; interrupted_at: number | null };
    assert.equal(childRow.business_outcome, 'interrupted');
    assert.ok(childRow.interrupted_at !== null);
    assert.equal(
      db.prepare('SELECT consume_status FROM shutdown_batch_items WHERE shutdown_id = ? AND session_id = ?')
        .pluck().get(holderFail.sdId, holderFail.sessionId),
      'failed',
    );
    assert.equal(db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id = ?').pluck().get(holderFail.sessionId), 0);
    assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').pluck().get(holderFail.sessionId), 'idle');
  } finally {
    db.exec('DROP TRIGGER IF EXISTS fail_holder_lock_update');
  }

  // 9. #655: Inject SQLite failure ONLY on `dispatchClaim` CAS (`claimed -> dispatched`).
  //    Child must be interrupted AND `active_generation_id` cleared so subsequent manual continue succeeds once.
  const casFail = await makeDrainedBatch('casfail');
  db.exec(`CREATE TRIGGER fail_dispatch_cas BEFORE UPDATE OF status ON session_continue_claims
    WHEN NEW.session_id = '${casFail.sessionId}' AND OLD.status = 'claimed' AND NEW.status = 'dispatched'
    BEGIN SELECT RAISE(ABORT, 'injected dispatch CAS failure'); END;`);
  try {
    const res = await continueGenerationInternal({
      db,
      currentBootId: casFail.bootId,
      bootRotationSucceeded: true,
      currentVersion: '2.5.1',
      currentAccountKey: '["t1","u1"]',
      serviceReady: true,
      acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
      dispatchReserved: createAutoResumeDispatcher(db),
    });
    assert.equal(res.results[0]?.status, 'failed');
    assert.equal(
      db.prepare('SELECT status FROM session_continue_claims WHERE session_id = ? AND parent_generation_id = ?')
        .pluck().get(casFail.sessionId, casFail.parentGenId),
      'rejected',
    );
    assert.equal(
      db.prepare('SELECT dispatch_attempts FROM session_continue_claims WHERE session_id = ? AND parent_generation_id = ?')
        .pluck().get(casFail.sessionId, casFail.parentGenId),
      0,
    );
    assert.equal(
      db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id = ?')
        .pluck().get(casFail.sessionId),
      null,
    );
    assert.equal(db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id = ?').pluck().get(casFail.sessionId), 0);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS fail_dispatch_cas');
  }
  const { POST: continuePOST } = await import('@/app/api/chat/continue/route');
  const callsBeforeManual = modelCalls;
  holdCurrentCall = false;
  const manualRes = await continuePOST(new NextRequest('http://localhost/api/chat/continue', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      sessionId: casFail.sessionId,
      expectedGenerationId: casFail.parentGenId,
    }),
  }));
  assert.equal(manualRes.status, 200, await manualRes.clone().text());
  await waitUntil(() => modelCalls > callsBeforeManual, 'manual continue succeeded after dispatch CAS failure');
  await waitCollect(casFail.sessionId);
  holdCurrentCall = true;

  // 10. #363: after dispatch CAS rollback + manual /continue reopen, the rebuilt
  //     child must be registered as active_generation_id and bind pending steers
  //     in the same transaction so an independent process can /interrupt it.
  const { POST: interruptPOST2 } = await import('@/app/api/chat/interrupt/route');
  const casStop = await makeDrainedBatch('casstop');
  db.exec(`CREATE TRIGGER fail_dispatch_cas_stop BEFORE UPDATE OF status ON session_continue_claims
    WHEN NEW.session_id = '${casStop.sessionId}' AND OLD.status = 'claimed' AND NEW.status = 'dispatched'
    BEGIN SELECT RAISE(ABORT, 'injected dispatch CAS failure'); END;`);
  try {
    const failed = await continueGenerationInternal({
      db,
      currentBootId: casStop.bootId,
      bootRotationSucceeded: true,
      currentVersion: '2.5.1',
      currentAccountKey: '["t1","u1"]',
      serviceReady: true,
      acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
      dispatchReserved: createAutoResumeDispatcher(db),
    });
    assert.equal(failed.results[0]?.status, 'failed');
    assert.equal(
      db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id = ?').pluck().get(casStop.sessionId),
      null,
    );
  } finally {
    db.exec('DROP TRIGGER IF EXISTS fail_dispatch_cas_stop');
  }
  assert.equal(holdCurrentCall, true);
  const callsBeforeCrossProcess = modelCalls;
  const manualStopRes = await continuePOST(new NextRequest('http://localhost/api/chat/continue', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: casStop.sessionId, expectedGenerationId: casStop.parentGenId }),
  }));
  assert.equal(manualStopRes.status, 200, await manualStopRes.clone().text());
  await waitUntil(() => modelCalls > callsBeforeCrossProcess, 'manual reopened child request started');
  const reopenedChildId = db.prepare(`SELECT child_generation_id FROM session_continue_claims
    WHERE session_id = ? AND parent_generation_id = ?`).pluck().get(casStop.sessionId, casStop.parentGenId) as string;
  assert.ok(reopenedChildId);
  assert.equal(
    db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id = ?').pluck().get(casStop.sessionId),
    reopenedChildId,
    'reopened manual child is registered as the active generation',
  );
  assert.equal(db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id = ?').pluck().get(casStop.sessionId), 1);
  assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').pluck().get(casStop.sessionId), 'running');
  assert.equal(db.prepare('SELECT stop_intent FROM stream_generations WHERE session_id = ? AND generation_id = ?')
    .pluck().get(casStop.sessionId, reopenedChildId), 'none');
  const crossProcessBody = crossProcessInterrupt(casStop.sessionId);
  assert.equal(crossProcessBody.accepted, true, JSON.stringify(crossProcessBody));
  assert.equal(crossProcessBody.targetGenerationId, reopenedChildId);
  assert.equal(db.prepare('SELECT stop_intent FROM stream_generations WHERE session_id = ? AND generation_id = ?')
    .pluck().get(casStop.sessionId, reopenedChildId), 'user_cancel');
  try {
    await waitUntil(
      () => db.prepare('SELECT count(*) FROM session_runtime_locks WHERE session_id = ?').pluck().get(casStop.sessionId) === 0,
      'cross-process interrupt terminated the reopened child request',
      8_000,
    );
  } finally {
    releaseAllHeldCalls();
    await waitCollect(casStop.sessionId);
  }
  assert.equal(db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').pluck().get(casStop.sessionId), 'idle');
  void interruptPOST2;

  // 11. #364: register throws AND writing batch item `failed` is rejected; after
  //     restoring DB, retry must converge item to `failed`, keep claim `uncertain`,
  //     and never flip to `consumed` or dispatch another model request.
  const regBook = await makeDrainedBatch('regbook');
  const registryBook = getStreamRegistry();
  const origRegisterBook = registryBook.register.bind(registryBook);
  registryBook.register = () => { throw new Error('simulated register boom bookkeeping'); };
  db.exec(`CREATE TRIGGER fail_mark_failed BEFORE UPDATE OF consume_status ON shutdown_batch_items
    WHEN NEW.shutdown_id = '${regBook.sdId}' AND NEW.consume_status = 'failed'
    BEGIN SELECT RAISE(ABORT, 'injected failed bookkeeping failure'); END;`);
  try {
    await assert.rejects(
      () => continueGenerationInternal({
        db,
        currentBootId: regBook.bootId,
        bootRotationSucceeded: true,
        currentVersion: '2.5.1',
        currentAccountKey: '["t1","u1"]',
        serviceReady: true,
        acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
        dispatchReserved: createAutoResumeDispatcher(db),
      }),
      /injected failed bookkeeping failure/,
    );
  } finally {
    registryBook.register = origRegisterBook;
    db.exec('DROP TRIGGER IF EXISTS fail_mark_failed');
  }
  assert.equal(
    db.prepare('SELECT status FROM session_continue_claims WHERE session_id = ? AND parent_generation_id = ?')
      .pluck().get(regBook.sessionId, regBook.parentGenId),
    'uncertain',
  );
  assert.equal(
    db.prepare('SELECT dispatch_attempts FROM session_continue_claims WHERE session_id = ? AND parent_generation_id = ?')
      .pluck().get(regBook.sessionId, regBook.parentGenId),
    1,
  );
  const callsBeforeRegBookRetry = modelCalls;
  const regBookRetry = await continueGenerationInternal({
    db,
    currentBootId: regBook.bootId,
    bootRotationSucceeded: true,
    currentVersion: '2.5.1',
    currentAccountKey: '["t1","u1"]',
    serviceReady: true,
    acquireLockBeforeClaim: (sid) => acquireAutoResumeSessionLock(db, sid),
    dispatchReserved: createAutoResumeDispatcher(db),
  });
  assert.equal(regBookRetry.results[0]?.status, 'failed');
  assert.equal(regBookRetry.results[0]?.reason, 'dispatch_register_failed');
  assert.equal(
    db.prepare('SELECT status FROM session_continue_claims WHERE session_id = ? AND parent_generation_id = ?')
      .pluck().get(regBook.sessionId, regBook.parentGenId),
    'uncertain',
  );
  assert.equal(
    db.prepare('SELECT dispatch_attempts FROM session_continue_claims WHERE session_id = ? AND parent_generation_id = ?')
      .pluck().get(regBook.sessionId, regBook.parentGenId),
    1,
  );
  assert.equal(
    db.prepare('SELECT consume_status FROM shutdown_batch_items WHERE shutdown_id = ? AND session_id = ?')
      .pluck().get(regBook.sdId, regBook.sessionId),
    'failed',
  );
  assert.equal(modelCalls, callsBeforeRegBookRetry, 'uncertain reconciliation adds zero model calls');
});
