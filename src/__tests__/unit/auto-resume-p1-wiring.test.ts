import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '@/lib/db/migrations';
import { getDb } from '@/lib/db/connection';
import { getAppBootState, persistShutdownBatch, activateShutdownBatch, recordShutdownItemDrainResult } from '@/lib/db/shutdown-batches';
import {
  consumeAdjacentShutdownBatchOnce,
  initializeBootStateOnce,
  resetAutoResumeBootStateForTests,
} from '@/lib/auto-resume-boot';
import { resetShutdownGateForTests } from '@/lib/shutdown-gate';
import { ShutdownCoordinator } from '../../../electron/shutdown-coordinator';
import { ShutdownPromptBroker } from '../../../electron/shutdown-prompt-broker';

test.beforeEach(() => {
  resetAutoResumeBootStateForTests();
  resetShutdownGateForTests();
});

test.afterEach(() => {
  resetAutoResumeBootStateForTests();
  resetShutdownGateForTests();
});

test('initializeBootStateOnce is single-flight and does not double-rotate', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initDb(db);

  const first = initializeBootStateOnce(db, 'boot-1');
  const second = initializeBootStateOnce(db, 'boot-2-ignored');
  assert.equal(first.rotationSucceeded, true);
  assert.equal(second.rotationSucceeded, true);
  assert.equal(first.bootState?.current_boot_id, 'boot-1');
  assert.equal(second.bootState?.current_boot_id, 'boot-1');
  assert.equal(getAppBootState(db)?.current_boot_id, 'boot-1');
  assert.equal(getAppBootState(db)?.prev_boot_id, null);
});

test('fresh DB calling POST /api/chat/shutdown initializes boot_id and persists intent without failing', async () => {
  const prevToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  process.env.ZERONE_CRON_SHUTDOWN_TOKEN = 'wire-test-token';
  try {
    const db = getDb();
    db.prepare('DELETE FROM app_boot_state').run();
    const { POST } = await import('@/app/api/chat/shutdown/route');
    const res = await POST(new Request('http://localhost/api/chat/shutdown', {
      method: 'POST',
      headers: {
        authorization: 'Bearer wire-test-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        shutdownId: `sd-fresh-${Date.now()}`,
        intent: 'restart',
        source: 'app:restart',
        fromVersion: '2.5.1',
        accountKey: '["t1","u1"]',
        allowAutoResume: true,
        deferActivation: true,
      }),
    }));
    assert.equal(res.status, 200);
    const body = await res.json() as { intentPersisted: boolean; requiresUserChoice: boolean };
    assert.equal(body.intentPersisted, true);
    assert.equal(body.requiresUserChoice, false);
    assert.ok(getAppBootState(db)?.current_boot_id);

    const saved = db.prepare('SELECT account_key, activated FROM shutdown_batches ORDER BY batch_seq DESC LIMIT 1')
      .get() as { account_key: string | null; activated: number };
    assert.equal(saved.account_key, '["t1","u1"]');
    assert.equal(saved.activated, 0);
  } finally {
    if (prevToken === undefined) delete process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
    else process.env.ZERONE_CRON_SHUTDOWN_TOKEN = prevToken;
  }
});

test('consumeAdjacentShutdownBatchOnce enforces trusted account key and caches only after signed-in evaluation', async () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initDb(db);
  db.prepare(`INSERT INTO chat_sessions (id, title, model, status) VALUES ('s-w1', 'Test', 'm', 'active')`).run();
  db.prepare(`INSERT INTO stream_generations (session_id, generation_id, state, started_at, origin_kind, stop_intent, business_outcome, continuable, chain_id, auto_continue_used)
    VALUES ('s-w1', 'g-w1', 'running', 1000, 'interactive', 'none', 'interrupted', 1, 'g-w1', 0)`).run();

  const b1 = initializeBootStateOnce(db, 'boot-w1');
  assert.equal(b1.rotationSucceeded, true);
  const baseNow = Date.now();
  persistShutdownBatch(db, {
    shutdownId: 'sd-w1',
    bootId: 'boot-w1',
    intent: 'restart',
    source: 'app:restart',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    accountKey: '["t1","u1"]',
    items: [{ processId: 'p1', sessionId: 's-w1', generationId: 'g-w1', userDecision: 'approved' }],
    now: baseNow - 1000,
    ttlMs: 60_000,
  });
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-w1', processId: 'p1', sessionId: 's-w1', generationId: 'g-w1',
    drainStatus: 'drained_with_proof', hasDurableProof: true, now: baseNow - 500,
  });
  activateShutdownBatch(db, 'sd-w1', 'completed', baseNow - 100);

  // Simulate process restart.
  resetAutoResumeBootStateForTests();
  initializeBootStateOnce(db, 'boot-w2');

  // Signed-out (null) MUST return ACCOUNT_MISSING and NOT poison the cache.
  const signedOut = await consumeAdjacentShutdownBatchOnce({
    db,
    currentVersion: '2.5.1',
    currentAccountKey: null,
    dispatchReserved: async () => ({ started: true }),
  });
  assert.equal(signedOut.skippedReason, 'ACCOUNT_MISSING');

  // Wrong account MUST return ACCOUNT_MISMATCH.
  const wrongAcct = await consumeAdjacentShutdownBatchOnce({
    db,
    currentVersion: '2.5.1',
    currentAccountKey: '["t1","other"]',
    dispatchReserved: async () => ({ started: true }),
  });
  assert.equal(wrongAcct.skippedReason, 'ACCOUNT_MISMATCH');
});

test('ShutdownCoordinator proceed-without-auto-resume cancel invokes abort and skips stopServices', async () => {
  let abortCalled = 0;
  let stopped = 0;
  let calls = 0;
  const coordinator = new ShutdownCoordinator({
    createId: () => 'sd-ui-abort',
    getAppVersion: () => '2.5.1',
    confirmShutdown: async () => ({
      action: 'confirm',
      approvedKeys: [{ processId: 'p1', sessionId: 's1', generationId: 'g1' }],
      vetoedKeys: [],
      allowAutoResume: true,
    }),
    confirmProceedWithoutAutoResume: async () => 'cancel',
    sendShutdownRequest: async () => {
      calls += 1;
      return { drained: false, intentPersisted: false, requiresUserChoice: true };
    },
    sendShutdownAbort: async () => { abortCalled += 1; },
    stopServices: async () => { stopped += 1; },
    onEnterExiting: () => {},
    executeQuit: () => {},
    executeRestart: () => {},
    executeUpdateInstall: () => {},
  });

  const outcome = await coordinator.requestShutdown({ source: 'app:restart', intent: 'restart' });
  assert.equal(outcome.aborted, true);
  assert.equal(calls, 1);
  assert.equal(abortCalled, 1);
  assert.equal(stopped, 0);
  assert.equal(coordinator.getState(), 'idle');
});

test('wiring smoke: instrumentation hook, preload shutdown API, and bilingual i18n keys', () => {
  const root = process.cwd();
  const instr = readFileSync(join(root, 'src/instrumentation-node.ts'), 'utf8');
  const preload = readFileSync(join(root, 'electron/preload.ts'), 'utf8');
  const zh = readFileSync(join(root, 'src/i18n/zh.ts'), 'utf8');
  const en = readFileSync(join(root, 'src/i18n/en.ts'), 'utf8');
  const shell = readFileSync(join(root, 'src/components/layout/AppShell.tsx'), 'utf8');

  assert.match(instr, /initializeBootStateOnce/);
  assert.match(preload, /shutdown:\s*\{[\s\S]*?shutdown:prompt[\s\S]*?shutdown:respond/);
  assert.match(shell, /<ShutdownConfirmDialog\s*\/>/);
  for (const key of [
    'shutdown.title.update_install',
    'shutdown.title.restart',
    'shutdown.title.quit',
    'shutdown.allowAutoResumeOnce',
    'shutdown.proceedTitle',
    'shutdown.proceedConfirm',
    'shutdown.proceedCancel',
  ]) {
    assert.ok(zh.includes(`'${key}'`), `missing zh key: ${key}`);
    assert.ok(en.includes(`'${key}'`), `missing en key: ${key}`);
  }
});

test('#322 ShutdownPromptBroker supports pull/resend and fails closed on window invalidation', async () => {
  const broker = new ShutdownPromptBroker();
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const send = (channel: 'shutdown:prompt' | 'shutdown:proceed-prompt', payload: unknown) => {
    sent.push({ channel, payload });
  };

  // Late mount pulls pending confirm prompt (same promptId preserved on resend).
  const confirmPromise = broker.requestConfirm({
    promptId: 'pr-1',
    shutdownId: 'sd-b1',
    intent: 'restart',
    fromVersion: '2.5.1',
    defaultSelectSafe: false,
    autoResumeAvailable: false,
    candidates: [],
  }, send);
  assert.equal(broker.getPending()?.kind, 'confirm');
  assert.equal(broker.getPending()?.payload.promptId, 'pr-1');
  assert.equal(broker.resendPending(send), true);
  assert.equal(sent.length, 2);
  assert.equal((sent[1].payload as { promptId: string }).promptId, 'pr-1');

  // Re-prompted round with fresh promptId rejects stale pr-1 reply.
  const round2Promise = broker.requestConfirm({
    promptId: 'pr-2',
    shutdownId: 'sd-b1',
    intent: 'update_install',
    fromVersion: '2.5.1',
    defaultSelectSafe: false,
    autoResumeAvailable: false,
    candidates: [],
  }, send);
  const round1Decision = await confirmPromise;
  assert.equal(round1Decision.action, 'cancel');
  assert.equal(broker.resolveConfirm({
    promptId: 'pr-1',
    shutdownId: 'sd-b1',
    action: 'confirm',
    approvedKeys: [],
    vetoedKeys: [],
    allowAutoResume: false,
  }), false);
  assert.equal(broker.getPending()?.payload.promptId, 'pr-2');

  // Window invalidation resolves round-2 confirm as cancel (no hang).
  assert.equal(broker.cancelForWindowInvalidated(), true);
  const decision = await round2Promise;
  assert.equal(decision.action, 'cancel');
  assert.equal(broker.getPending(), null);

  // Proceed prompt window invalidation resolves as cancel so server aborts back to open.
  const proceedPromise = broker.requestProceed({ promptId: 'pr-3', shutdownId: 'sd-b2', intent: 'restart' }, send);
  assert.equal(broker.cancelForWindowInvalidated(), true);
  assert.equal(await proceedPromise, 'cancel');
  assert.equal(broker.getPending(), null);
});

test('#324 foreign boot_id cannot persist/activate; failed boot B breaks adjacency for C; per-account cache isolation', async () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initDb(db);
  db.prepare(`INSERT INTO chat_sessions (id, title, model, status) VALUES ('s-gap', 'Gap', 'm', 'active')`).run();
  db.prepare(`INSERT INTO stream_generations (session_id, generation_id, state, started_at, origin_kind, stop_intent, business_outcome, continuable, chain_id, auto_continue_used)
    VALUES ('s-gap', 'g-gap', 'running', 1000, 'interactive', 'none', 'interrupted', 1, 'g-gap', 0)`).run();

  // Boot A creates valid activated batch.
  assert.equal(initializeBootStateOnce(db, 'boot-A').rotationSucceeded, true);
  const now = Date.now();
  persistShutdownBatch(db, {
    shutdownId: 'sd-A',
    bootId: 'boot-A',
    intent: 'restart',
    source: 'app:restart',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    accountKey: 'acct-A',
    items: [{ processId: 'p1', sessionId: 's-gap', generationId: 'g-gap', userDecision: 'approved' }],
    now: now - 1000,
    ttlMs: 60_000,
  });
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-A', processId: 'p1', sessionId: 's-gap', generationId: 'g-gap',
    drainStatus: 'drained_with_proof', hasDurableProof: true, now: now - 500,
  });
  assert.equal(activateShutdownBatch(db, 'sd-A', 'completed', now - 100, 'boot-A'), true);

  // Attempting to persist under a stale/foreign boot_id MUST throw.
  assert.throws(() => persistShutdownBatch(db, {
    shutdownId: 'sd-foreign',
    bootId: 'boot-foreign',
    intent: 'restart',
    source: 'app:restart',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    accountKey: 'acct-A',
    items: [],
  }));

  // Boot B fails rotation -> records boot gap deactivating A's batch.
  resetAutoResumeBootStateForTests();
  db.exec(`CREATE TEMP TRIGGER block_boot_rot BEFORE UPDATE OF current_boot_id ON app_boot_state
    BEGIN SELECT RAISE(ABORT, 'injected boot rotation failure'); END;`);
  const bootB = initializeBootStateOnce(db, 'boot-B');
  assert.equal(bootB.rotationSucceeded, false);
  db.exec('DROP TRIGGER block_boot_rot');

  // Boot C recovers -> MUST NOT pick up A's batch as adjacent!
  resetAutoResumeBootStateForTests();
  initializeBootStateOnce(db, 'boot-C');
  const bootCRes = await consumeAdjacentShutdownBatchOnce({
    db,
    currentVersion: '2.5.1',
    currentAccountKey: 'acct-A',
    dispatchReserved: async () => { throw new Error('must not dispatch across boot gap'); },
  });
  assert.equal(bootCRes.skippedReason, 'NO_ELIGIBLE_ADJACENT_BATCH');

  // Per-account cache isolation: B then A never share the same Promise.
  resetAutoResumeBootStateForTests();
  initializeBootStateOnce(db, 'boot-iso-1');
  persistShutdownBatch(db, {
    shutdownId: 'sd-iso',
    bootId: 'boot-iso-1',
    intent: 'restart',
    source: 'app:restart',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    accountKey: 'acct-A',
    items: [{ processId: 'p1', sessionId: 's-gap', generationId: 'g-gap', userDecision: 'approved' }],
    now: now - 500,
    ttlMs: 60_000,
  });
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-iso', processId: 'p1', sessionId: 's-gap', generationId: 'g-gap',
    drainStatus: 'drained_with_proof', hasDurableProof: true, now: now - 200,
  });
  activateShutdownBatch(db, 'sd-iso', 'completed', now - 100, 'boot-iso-1');
  resetAutoResumeBootStateForTests();
  initializeBootStateOnce(db, 'boot-iso-2');

  const resB = await consumeAdjacentShutdownBatchOnce({
    db, currentVersion: '2.5.1', currentAccountKey: 'acct-B',
    dispatchReserved: async () => ({ started: true }),
  });
  const resA = await consumeAdjacentShutdownBatchOnce({
    db, currentVersion: '2.5.1', currentAccountKey: 'acct-A',
    dispatchReserved: async () => ({ started: true }),
  });
  assert.equal(resB.skippedReason, 'ACCOUNT_MISMATCH');
  assert.notEqual(resA.skippedReason, 'ACCOUNT_MISMATCH');
});

test('#332 boot-gap marker stays on disk if rotation fails and clears only after commit', () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'zerone-boot-gap-'));
  const dbPath = join(dir, 'test.db');
  const markerPath = join(dir, '.zerone-boot-gap');
  const db = new Database(dbPath);
  try {
    db.pragma('foreign_keys = ON');
    initDb(db);
    assert.equal(initializeBootStateOnce(db, 'boot-file-A').rotationSucceeded, true);
    writeFileSync(markerPath, String(Date.now()), 'utf-8');

    // Inject rotation failure: marker MUST remain on disk.
    resetAutoResumeBootStateForTests();
    db.exec(`CREATE TEMP TRIGGER block_file_boot BEFORE UPDATE OF current_boot_id ON app_boot_state
      BEGIN SELECT RAISE(ABORT, 'injected file boot failure'); END;`);
    assert.equal(initializeBootStateOnce(db, 'boot-file-B').rotationSucceeded, false);
    assert.equal(existsSync(markerPath), true);
    db.exec('DROP TRIGGER block_file_boot');

    // Next boot C succeeds: prev_boot_id is broken to NULL and marker is removed.
    resetAutoResumeBootStateForTests();
    const bootC = initializeBootStateOnce(db, 'boot-file-C');
    assert.equal(bootC.rotationSucceeded, true);
    assert.equal(bootC.bootState?.prev_boot_id, null);
    assert.equal(existsSync(markerPath), false);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
