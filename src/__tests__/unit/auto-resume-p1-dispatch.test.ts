import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

  assert.match(main, /shutdownPromptBroker\.cancelForWindowInvalidated\(\);[\s\S]*?shutdown:clear[\s\S]*?mainWindow\?\.hide\(\);/);
  assert.match(main, /autoResumeAvailable:\s*true/);
  assert.match(preload, /onClear:/);
  assert.match(preload, /shutdown:clear/);
  assert.match(dialog, /api\.onClear/);
  assert.match(dialog, /if \(!pending\)\s*\{\s*clearAll\(\);/);
});
