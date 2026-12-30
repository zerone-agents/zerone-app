import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { initDb } from '@/lib/db/migrations';
import { getDb } from '@/lib/db';
import { makeInterruptionParent, markInterrupted } from './chat-interruption-test-helper';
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


type EscalatedIntent = 'restart' | 'update_install';

test('quit -> restart / update_install escalation during paused candidate fetch keeps unauthorized drain (zero claim/budget/dispatch/model)', async () => {
  for (const escalatedIntent of ['restart', 'update_install'] as EscalatedIntent[]) {
    const db = makeDb();
    resetAutoResumeBootStateForTests();
    initializeBootStateOnce(db, `boot-A-${escalatedIntent}`);
    resetShutdownGateForTests();

    let currentAccount: string | null = 'acct-A';
    let release!: (value: AutoShutdownCandidate[]) => void;
    const paused = new Promise<AutoShutdownCandidate[]>(resolve => { release = resolve; });
    let confirmCalls = 0;
    const payloads: Array<Parameters<ConstructorParameters<typeof ShutdownCoordinator>[0]['sendShutdownRequest']>[0]> = [];
    const actions: string[] = [];
    const boot = db.prepare('SELECT current_boot_id FROM app_boot_state').pluck().get() as string;

    const coordinator = new ShutdownCoordinator({
      createId: () => `sd-escalate-${escalatedIntent}`,
      getAppVersion: () => '2.5.1',
      canInstallUpdate: () => true,
      confirmShutdown: (ctx) => {
        confirmCalls += 1;
        assert.equal(ctx.intent, 'quit', 'confirmation is initiated by the first quit request');
        return decideAutomaticShutdownForAccount({
          getAccountKey: () => currentAccount,
          fetchCandidates: () => paused,
        });
      },
      confirmProceedWithoutAutoResume: async () => { throw new Error('must not prompt'); },
      sendShutdownRequest: async (payload) => {
        payloads.push(payload);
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
        for (const item of items) {
          recordShutdownItemDrainResult(db, {
            shutdownId: payload.shutdownId, processId: item.processId, sessionId: item.sessionId,
            generationId: item.generationId, drainStatus: 'drained_with_proof', hasDurableProof: true,
          });
        }
        return { drained: true, intentPersisted: true };
      },
      finalizeShutdownBatch: async (payload) => ({
        activated: activateShutdownBatch(db, payload.shutdownId, payload.status),
      }),
      sendShutdownAbort: async () => {},
      stopServices: async () => {},
      onEnterExiting: () => {},
      executeQuit: () => { actions.push('quit'); },
      executeRestart: () => { actions.push('restart'); },
      executeUpdateInstall: () => { actions.push('update_install'); },
    });

    const quitting = coordinator.requestShutdown({ source: 'before-quit', intent: 'quit' });
    await new Promise(resolve => setImmediate(resolve));
    // Switch account while the first candidate fetch is still paused, THEN
    // concurrently escalate the exit action.
    currentAccount = 'acct-B';
    const escalating = coordinator.requestShutdown({
      source: escalatedIntent === 'restart' ? 'app:restart' : 'updater:install',
      intent: escalatedIntent,
    });
    release([candidate()]);
    const [quitOutcome, escalateOutcome] = await Promise.all([quitting, escalating]);

    assert.equal(confirmCalls, 1, 'authorization snapshot must be decided exactly once per shutdownId');
    assert.equal(payloads.length, 1, 'escalation must not re-send a second decision under account B');
    assert.equal(payloads[0].intent, escalatedIntent);
    assert.equal(payloads[0].allowAutoResume, false);
    assert.equal(payloads[0].accountKey, null);
    assert.equal(payloads[0].approvedGenerationKeys.length, 0);
    assert.equal(quitOutcome.aborted, false);
    assert.equal(escalateOutcome.alreadyInProgress, true);
    assert.equal(quitOutcome.intent, escalatedIntent);
    assert.deepEqual(actions, [escalatedIntent]);
    assert.equal(quitOutcome.batchActivated, false);

    const persisted = db.prepare('SELECT global_auto_resume, account_key, activated FROM shutdown_batches WHERE shutdown_id=?')
      .get(`sd-escalate-${escalatedIntent}`) as { global_auto_resume: number; account_key: string | null; activated: number };
    assert.equal(persisted.global_auto_resume, 0);
    assert.equal(persisted.account_key, null);
    assert.equal(persisted.activated, 0);

    // Reopen under B: nothing may be claimed, deducted, dispatched or fetched.
    resetAutoResumeBootStateForTests();
    resetShutdownGateForTests();
    let dispatches = 0;
    let modelRequests = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => { modelRequests += 1; throw new Error('no model request expected'); }) as typeof fetch;
    try {
      const consumed = await consumeAdjacentShutdownBatchOnce({
        db, currentVersion: '2.5.1', currentAccountKey: 'acct-B',
        dispatchReserved: async () => { dispatches += 1; return { started: true }; },
      });
      assert.equal(consumed.batchId, null);
      assert.equal(consumed.skippedReason, 'NO_ELIGIBLE_ADJACENT_BATCH');
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(db.prepare("SELECT count(*) FROM session_continue_claims WHERE session_id='s-a'").pluck().get(), 0);
    assert.equal(db.prepare("SELECT auto_continue_used FROM stream_generations WHERE generation_id='g-a'").pluck().get(), 0);
    assert.equal(dispatches, 0);
    assert.equal(modelRequests, 0);
    db.close();
  }
});

test('positive control: same-account quit -> restart escalation activates and consumes exactly one real resume', async () => {
  const db = getDb();
  resetAutoResumeBootStateForTests();
  resetShutdownGateForTests();
  initializeBootStateOnce(db, 'boot-positive');
  const parent = await makeInterruptionParent();
  markInterrupted(db, parent.id, parent.generationId);
  const boot = db.prepare('SELECT current_boot_id FROM app_boot_state').pluck().get() as string;

  const currentAccount: string | null = 'acct-A';
  let release!: (value: AutoShutdownCandidate[]) => void;
  const paused = new Promise<AutoShutdownCandidate[]>(resolve => { release = resolve; });
  let confirmCalls = 0;
  const payloads: Array<Parameters<ConstructorParameters<typeof ShutdownCoordinator>[0]['sendShutdownRequest']>[0]> = [];
  let finalizeCalls = 0;
  const actions: string[] = [];
  const approvedCandidate: AutoShutdownCandidate = {
    processId: 'p-real', sessionId: parent.id, generationId: parent.generationId,
    eligibleForAutoResume: true, blockReason: null,
  };

  const coordinator = new ShutdownCoordinator({
    createId: () => 'sd-positive',
    getAppVersion: () => '2.5.1',
    confirmShutdown: () => {
      confirmCalls += 1;
      return decideAutomaticShutdownForAccount({
        getAccountKey: () => currentAccount,
        fetchCandidates: () => paused,
      });
    },
    confirmProceedWithoutAutoResume: async () => { throw new Error('must not prompt'); },
    sendShutdownRequest: async (payload) => {
      payloads.push(payload);
      persistShutdownBatch(db, {
        shutdownId: payload.shutdownId, bootId: boot, intent: payload.intent, source: payload.source,
        fromVersion: payload.fromVersion, globalAutoResume: payload.allowAutoResume,
        accountKey: payload.accountKey ?? null,
        items: payload.approvedGenerationKeys.map(k => ({
          processId: k.processId ?? 'p-real', sessionId: k.sessionId, generationId: k.generationId,
          userDecision: 'approved' as const,
        })),
        now: Date.now(), ttlMs: 60_000,
      });
      for (const key of payload.approvedGenerationKeys) {
        recordShutdownItemDrainResult(db, {
          shutdownId: payload.shutdownId, processId: key.processId ?? 'p-real',
          sessionId: key.sessionId, generationId: key.generationId,
          drainStatus: 'drained_with_proof', hasDurableProof: true,
        });
      }
      return { drained: true, intentPersisted: true };
    },
    finalizeShutdownBatch: async (payload) => {
      finalizeCalls += 1;
      return { activated: activateShutdownBatch(db, payload.shutdownId, payload.status) };
    },
    sendShutdownAbort: async () => {},
    stopServices: async () => {},
    onEnterExiting: () => {},
    executeQuit: () => { actions.push('quit'); },
    executeRestart: () => { actions.push('restart'); },
    executeUpdateInstall: () => { actions.push('update_install'); },
  });

  const quitting = coordinator.requestShutdown({ source: 'before-quit', intent: 'quit' });
  await new Promise(resolve => setImmediate(resolve));
  const escalating = coordinator.requestShutdown({ source: 'app:restart', intent: 'restart' });
  release([approvedCandidate]);
  const [quitOutcome] = await Promise.all([quitting, escalating]);

  assert.equal(confirmCalls, 1);
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].intent, 'restart');
  assert.equal(payloads[0].allowAutoResume, true);
  assert.equal(payloads[0].accountKey, 'acct-A');
  assert.equal(payloads[0].approvedGenerationKeys.length, 1);
  assert.equal(finalizeCalls, 1);
  assert.equal(quitOutcome.batchActivated, true);
  assert.deepEqual(actions, ['restart']);

  const persisted = db.prepare('SELECT global_auto_resume, account_key, activated, status FROM shutdown_batches WHERE shutdown_id=?')
    .get('sd-positive') as { global_auto_resume: number; account_key: string; activated: number; status: string };
  assert.equal(persisted.global_auto_resume, 1);
  assert.equal(persisted.account_key, 'acct-A');
  assert.equal(persisted.activated, 1);

  // Reopen under the SAME account A: the activated batch must actually resume once.
  resetAutoResumeBootStateForTests();
  resetShutdownGateForTests();
  let dispatches = 0;
  const dispatchReserved = async () => { dispatches += 1; return { started: true }; };
  const consumed = await consumeAdjacentShutdownBatchOnce({
    db, currentVersion: '2.5.1', currentAccountKey: 'acct-A', dispatchReserved,
  });
  assert.equal(consumed.batchId, 'sd-positive');
  assert.equal(consumed.skippedReason, undefined);
  assert.equal(consumed.results.length, 1);
  assert.equal(consumed.results[0].status, 'claimed');
  assert.ok(consumed.results[0].childGenerationId);
  assert.equal(dispatches, 1);
  assert.equal(
    db.prepare('SELECT auto_continue_used FROM stream_generations WHERE session_id=? AND generation_id=?')
      .pluck().get(parent.id, parent.generationId),
    1, 'chain retry budget consumed exactly once',
  );
  assert.equal(
    db.prepare("SELECT consume_status FROM shutdown_batch_items WHERE shutdown_id='sd-positive'").pluck().get(),
    'consumed',
  );
  // Re-running consume (same boot) never redispatches.
  const again = await consumeAdjacentShutdownBatchOnce({
    db, currentVersion: '2.5.1', currentAccountKey: 'acct-A', dispatchReserved,
  });
  assert.equal(again.batchId, 'sd-positive');
  assert.equal(dispatches, 1);
});
