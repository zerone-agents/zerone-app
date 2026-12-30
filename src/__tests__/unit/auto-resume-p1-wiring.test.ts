import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
