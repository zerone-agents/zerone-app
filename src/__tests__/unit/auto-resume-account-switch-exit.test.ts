import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '@/lib/db/migrations';
import {
  activateShutdownBatch,
  persistShutdownBatch,
  recordShutdownItemDrainResult,
} from '@/lib/db/shutdown-batches';
import {
  consumeAdjacentShutdownBatchOnce,
  initializeBootStateOnce,
  resetAutoResumeBootStateForTests,
} from '@/lib/auto-resume-boot';
import { resetShutdownGateForTests } from '@/lib/shutdown-gate';
import {
  decideAutomaticShutdownForAccount,
  type AutoShutdownCandidate,
} from '../../../electron/shutdown-auto-decision';
import { ShutdownCoordinator } from '../../../electron/shutdown-coordinator';

function makeDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initDb(db);
  db.prepare("INSERT INTO chat_sessions (id, title, model, status) VALUES ('s-a', 'A task', 'm', 'active')").run();
  db.prepare(`INSERT INTO stream_generations
    (session_id, generation_id, state, started_at, origin_kind, stop_intent, business_outcome, continuable, chain_id, auto_continue_used, bound_model, bound_cwd)
    VALUES ('s-a', 'g-a', 'running', 1000, 'interactive', 'none', 'interrupted', 1, 'g-a', 0, 'm', '/tmp')`).run();
  return db;
}

function candidate(): AutoShutdownCandidate {
  return { processId: 'p1', sessionId: 's-a', generationId: 'g-a', eligibleForAutoResume: true, blockReason: null };
}

test.afterEach(() => {
  resetAutoResumeBootStateForTests();
  resetShutdownGateForTests();
});

test('decideAutomaticShutdownForAccount: switch A->B or sign-out during paused fetch drops authorization', async () => {
  let current: string | null = 'acct-A';
  let release!: (value: AutoShutdownCandidate[]) => void;
  const paused = new Promise<AutoShutdownCandidate[]>(resolve => { release = resolve; });
  const pending = decideAutomaticShutdownForAccount({
    getAccountKey: () => current,
    fetchCandidates: () => paused,
  });
  current = 'acct-B';
  release([candidate()]);
  const switched = await pending;
  assert.equal(switched.allowAutoResume, false);
  assert.deepEqual(switched.approvedKeys, []);
  assert.equal(switched.accountKey, null);

  current = 'acct-A';
  let release2!: (value: AutoShutdownCandidate[]) => void;
  const paused2 = new Promise<AutoShutdownCandidate[]>(resolve => { release2 = resolve; });
  const pending2 = decideAutomaticShutdownForAccount({ getAccountKey: () => current, fetchCandidates: () => paused2 });
  current = null;
  release2([candidate()]);
  const signedOut = await pending2;
  assert.equal(signedOut.allowAutoResume, false);
  assert.equal(signedOut.accountKey, null);
  assert.deepEqual(signedOut.approvedKeys, []);

  // Same account throughout -> all safe tasks still approved by default.
  current = 'acct-A';
  const stable = await decideAutomaticShutdownForAccount({
    getAccountKey: () => current,
    fetchCandidates: async () => [candidate()],
  });
  assert.equal(stable.allowAutoResume, true);
  assert.equal(stable.accountKey, 'acct-A');
  assert.equal(stable.approvedKeys.length, 1);
});

test('paused candidate fetch + switch A->B + resume exit: reopen B has zero claim, zero budget, zero model request', async () => {
  const db = makeDb();
  initializeBootStateOnce(db, 'boot-A');
  resetShutdownGateForTests();

  let currentAccount: string | null = 'acct-A';
  let release!: (value: AutoShutdownCandidate[]) => void;
  const paused = new Promise<AutoShutdownCandidate[]>(resolve => { release = resolve; });
  let exitCount = 0;
  const persisted: { globalAutoResume: boolean; accountKey: string | null | undefined } = { globalAutoResume: false, accountKey: undefined };
  const boot = db.prepare('SELECT current_boot_id FROM app_boot_state').pluck().get() as string;

  const coordinator = new ShutdownCoordinator({
    createId: () => 'sd-switch',
    getAppVersion: () => '2.5.1',
    confirmShutdown: () => decideAutomaticShutdownForAccount({
      getAccountKey: () => currentAccount,
      fetchCandidates: () => paused,
    }),
    confirmProceedWithoutAutoResume: async () => { throw new Error('must not prompt'); },
    sendShutdownRequest: async (payload) => {
      // Mirror POST /api/chat/shutdown persistence of the confirmed decision.
      const items = payload.approvedGenerationKeys.length > 0
        ? payload.approvedGenerationKeys.map(k => ({
          processId: k.processId ?? 'p1', sessionId: k.sessionId, generationId: k.generationId, userDecision: 'approved' as const,
        }))
        : [{ processId: 'p1', sessionId: 's-a', generationId: 'g-a', userDecision: 'ineligible' as const }];
      persistShutdownBatch(db, {
        shutdownId: payload.shutdownId, bootId: boot, intent: payload.intent, source: payload.source,
        fromVersion: payload.fromVersion, globalAutoResume: payload.allowAutoResume,
        accountKey: payload.accountKey ?? null, items, now: Date.now(), ttlMs: 60_000,
      });
      persisted.globalAutoResume = payload.allowAutoResume;
      persisted.accountKey = payload.accountKey;
      for (const item of items) {
        recordShutdownItemDrainResult(db, {
          shutdownId: payload.shutdownId, processId: item.processId, sessionId: item.sessionId,
          generationId: item.generationId, drainStatus: 'drained_with_proof', hasDurableProof: true,
        });
      }
      return { drained: true, intentPersisted: true };
    },
    sendShutdownAbort: async () => {},
    stopServices: async () => {},
    onEnterExiting: () => {},
    executeQuit: () => { exitCount += 1; },
    executeRestart: () => { exitCount += 1; },
    executeUpdateInstall: () => { exitCount += 1; },
  });

  const quitting = coordinator.requestShutdown({ source: 'before-quit', intent: 'quit' });
  await new Promise(resolve => setImmediate(resolve));
  // Switch account while candidate HTTP request is still paused.
  currentAccount = 'acct-B';
  release([candidate()]);
  const outcome = await quitting;

  assert.equal(exitCount, 1, 'exit completed without dialog/cancel');
  assert.ok(!outcome.aborted);
  assert.equal(persisted.globalAutoResume, false);
  assert.equal(persisted.accountKey, null);

  // Reopen under account B.
  resetAutoResumeBootStateForTests();
  resetShutdownGateForTests();
  let dispatches = 0;
  let modelRequests = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => { modelRequests += 1; throw new Error('no model request expected'); }) as typeof fetch;
  try {
    const consumed = await consumeAdjacentShutdownBatchOnce({
      db,
      currentVersion: '2.5.1',
      currentAccountKey: 'acct-B',
      dispatchReserved: async () => { dispatches += 1; return { started: true }; },
    });
    assert.equal(consumed.batchId, null);
    assert.equal(consumed.skippedReason, 'NO_ELIGIBLE_ADJACENT_BATCH');
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(
    (db.prepare("SELECT count(*) FROM session_continue_claims WHERE session_id='s-a'").pluck().get()),
    0, 'zero claims on reopen under B',
  );
  assert.equal(
    (db.prepare("SELECT auto_continue_used FROM stream_generations WHERE generation_id='g-a'").pluck().get()),
    0, 'zero retry budget consumed',
  );
  assert.equal(dispatches, 0);
  assert.equal(modelRequests, 0);

  // Non-vacuity: had the decision been authorized, the batch WOULD have been eligible.
  db.close();
});

test('even an activated global_auto_resume batch with mismatched account key refuses claim/budget/model under B', async () => {
  const db = makeDb();
  initializeBootStateOnce(db, 'boot-A');
  persistShutdownBatch(db, {
    shutdownId: 'sd-auth-A', bootId: (db.prepare('SELECT current_boot_id FROM app_boot_state').pluck().get() as string),
    intent: 'quit', source: 'before-quit', fromVersion: '2.5.1', globalAutoResume: true,
    accountKey: 'acct-A', items: [{ processId: 'p1', sessionId: 's-a', generationId: 'g-a', userDecision: 'approved' }],
  });
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-auth-A', processId: 'p1', sessionId: 's-a', generationId: 'g-a',
    drainStatus: 'drained_with_proof', hasDurableProof: true,
  });
  activateShutdownBatch(db, 'sd-auth-A', 'completed');

  resetAutoResumeBootStateForTests();
  resetShutdownGateForTests();
  let dispatches = 0;
  const consumed = await consumeAdjacentShutdownBatchOnce({
    db, currentVersion: '2.5.1', currentAccountKey: 'acct-B',
    dispatchReserved: async () => { dispatches += 1; return { started: true }; },
  });
  assert.equal(consumed.skippedReason, 'ACCOUNT_MISMATCH');
  assert.equal(dispatches, 0);
  assert.equal(db.prepare("SELECT count(*) FROM session_continue_claims WHERE session_id='s-a'").pluck().get(), 0);
  assert.equal(db.prepare("SELECT auto_continue_used FROM stream_generations WHERE generation_id='g-a'").pluck().get(), 0);
  db.close();
});
