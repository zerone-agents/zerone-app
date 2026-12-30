import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import os from 'node:os';
import Database from 'better-sqlite3';
import { initDb } from '@/lib/db/migrations';
import {
  activateShutdownBatch,
  finalizeBatchIfAllConsumed,
  getAppBootState,
  getEligibleAdjacentShutdownBatch,
  listShutdownBatchItems,
  persistShutdownBatch,
  recordShutdownItemDrainResult,
  rotateAppBootState,
  upgradeShutdownBatchIntent,
} from '@/lib/db/shutdown-batches';
import {
  abortShutdownChoice,
  beginPreparingShutdown,
  enterAwaitingChoice,
  getShutdownGateState,
  isShutdownBlocked,
  resetShutdownGateForTests,
  tryStartProceedingDrain,
} from '@/lib/shutdown-gate';
import {
  deletePendingCollect,
  getPendingCollect,
  getPendingCollectGenerations,
  setPendingCollect,
} from '@/lib/pending-collects';
import { verifyGenerationDrainProof } from '@/lib/shutdown-proof';
import {
  canReopenAutoClaimForManual,
  continueGenerationInternal,
  reopenAutoClaimForManualCAS,
} from '@/lib/auto-resume-internal';
import { ShutdownCoordinator } from '../../../electron/shutdown-coordinator';

function createTestDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  initDb(db);
  return db;
}

function seedSession(db: Database.Database, sessionId: string, cwd = os.tmpdir()) {
  const nowIso = new Date().toISOString();
  db.prepare(`INSERT INTO chat_sessions (id, title, model, working_directory, status)
    VALUES (?, ?, 'test-model', ?, 'active')`)
    .run(sessionId, `Session ${sessionId}`, cwd);
  const sdkSessionId = `sdk-${sessionId}`;
  const branchId = `br-${sessionId}`;
  db.transaction(() => {
    db.prepare(`INSERT INTO sdk_sessions
      (session_id, app_scope_id, root_session_id, metadata_json, current_branch_id, transcript_revision, created_at, updated_at)
      VALUES (?, ?, ?, '{}', ?, 1, ?, ?)`)
      .run(sdkSessionId, sessionId, sdkSessionId, branchId, nowIso, nowIso);
    db.prepare(`INSERT INTO sdk_branches (session_id, branch_id, created_at) VALUES (?, ?, ?)`)
      .run(sdkSessionId, branchId, nowIso);
  })();
  db.prepare('UPDATE chat_sessions SET sdk_session_id = ? WHERE id = ?')
    .run(sdkSessionId, sessionId);
  return { sdkSessionId, branchId };
}

function seedGeneration(
  db: Database.Database,
  opts: {
    sessionId: string;
    generationId: string;
    sdkSessionId: string;
    branchId: string;
    state?: string;
    originKind?: string;
    stopIntent?: string;
    businessOutcome?: string;
    continuable?: number;
    interruptedAt?: number | null;
    sealed?: number;
    chainId?: string;
    autoContinueUsed?: number;
    ownerPromptId?: string;
    withAssistantAnswer?: boolean;
    withPendingTail?: boolean;
    withActiveProducer?: boolean;
    withHandoff?: boolean;
  },
) {
  const now = Date.now();
  const ownerPromptId = opts.ownerPromptId ?? `temp-${randomUUID()}`;
  const userRecordId = `rec-user-${opts.generationId}`;
  const userMsgId = `msg-user-${opts.generationId}`;
  const opId = `op-${opts.generationId}`;
  const commitToken = opts.withHandoff ? `tok-${opts.generationId}` : null;

  db.prepare(`INSERT INTO stream_generations
    (session_id, generation_id, state, started_at, terminal_seq, commit_token, committed_through_seq,
     interrupted_at, origin_kind, stop_intent, business_outcome, continuable, chain_id, auto_continue_used,
     last_activity_at, bound_branch_id, bound_model, bound_cwd)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'test-model', ?)`)
    .run(
      opts.sessionId,
      opts.generationId,
      opts.state ?? (opts.withHandoff ? 'persisted-awaiting-reconciliation' : 'running'),
      now - 1000,
      opts.withHandoff ? 1 : null,
      commitToken,
      opts.withHandoff ? 1 : null,
      opts.interruptedAt !== undefined ? opts.interruptedAt : (opts.withHandoff ? null : now - 500),
      opts.originKind ?? 'interactive',
      opts.stopIntent ?? 'none',
      opts.businessOutcome ?? 'interrupted',
      opts.continuable ?? (opts.withHandoff ? 0 : 1),
      opts.chainId ?? opts.generationId,
      opts.autoContinueUsed ?? 0,
      now - 500,
      opts.branchId,
      os.tmpdir(),
    );

  // SDK user message record + effective branch + receipt (for resolveOwnerPromptProof).
  const nowIso = new Date(now - 900).toISOString();
  db.prepare(`INSERT INTO sdk_message_records (record_id, message_id, kind, actor_json, created_at, message_json)
    VALUES (?, ?, 'message', '{}', ?, ?)`)
    .run(userRecordId, userMsgId, nowIso, JSON.stringify({ role: 'user', content: 'Run task' }));
  db.prepare(`INSERT INTO sdk_branch_effective (session_id, branch_id, ordinal, record_id, message_id)
    VALUES (?, ?, 0, ?, ?)`)
    .run(opts.sdkSessionId, opts.branchId, userRecordId, userMsgId);
  db.prepare(`INSERT INTO sdk_context_segments (session_id, branch_id, ordinal, kind)
    VALUES (?, ?, 0, 'records')`)
    .run(opts.sdkSessionId, opts.branchId);
  db.prepare(`INSERT INTO sdk_context_refs (session_id, branch_id, segment_ordinal, ordinal, record_id)
    VALUES (?, ?, 0, 0, ?)`)
    .run(opts.sdkSessionId, opts.branchId, userRecordId);
  db.prepare(`INSERT INTO session_input_receipts (app_session_id, generation_id, client_message_id, record_id, message_id)
    VALUES (?, ?, ?, ?, ?)`)
    .run(opts.sessionId, opts.generationId, ownerPromptId, userRecordId, userMsgId);

  // Control / seal state.
  db.prepare(`INSERT INTO sdk_generation_control (app_session_id, generation_id, sealed) VALUES (?, ?, ?)`)
    .run(opts.sessionId, opts.generationId, opts.sealed ?? 1);

  if (opts.withActiveProducer) {
    db.prepare(`INSERT INTO sdk_generation_producers (app_session_id, generation_id, producer_id, ended)
      VALUES (?, ?, 'prod-1', 0)`).run(opts.sessionId, opts.generationId);
  }

  // Operation journal & receipt.
  db.prepare(`INSERT INTO sdk_operation_journal (operation_id, session_id, fingerprint, prepared_json, app_session_id, generation_id, state, created_at)
    VALUES (?, ?, 'fp-1', ?, ?, ?, ?, ?)`)
    .run(
      opId,
      opts.sdkSessionId,
      opts.withHandoff ? null : JSON.stringify({ sessionId: opts.sdkSessionId, payload: { newRecords: [] } }),
      opts.sessionId,
      opts.generationId,
      opts.withPendingTail ? 'prepared' : (opts.withHandoff ? 'handed-off' : 'committed'),
      now - 800,
    );
  if (!opts.withPendingTail) {
    db.prepare(`INSERT INTO sdk_operation_receipts (session_id, operation_id, fingerprint, receipt_json, committed_at, recycled)
      VALUES (?, ?, 'fp-1', ?, ?, 0)`)
      .run(
        opts.sdkSessionId,
        opId,
        JSON.stringify({ sessionId: opts.sdkSessionId, operationId: opId, fingerprint: 'fp-1' }),
        now - 700,
      );
  }
  const commitSeq = opts.withPendingTail
    ? null
    : (db.prepare('SELECT commit_seq FROM sdk_operation_receipts WHERE session_id=? AND operation_id=?')
      .pluck().get(opts.sdkSessionId, opId) as number);
  db.prepare(`INSERT INTO sdk_generation_operations (app_session_id, generation_id, operation_id, session_id, commit_seq, state)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(
      opts.sessionId,
      opts.generationId,
      opId,
      opts.sdkSessionId,
      commitSeq,
      opts.withPendingTail ? 'prepared' : (opts.withHandoff ? 'handed-off' : 'committed'),
    );

  if (opts.withHandoff) {
    db.prepare(`INSERT INTO sdk_generation_records (app_session_id, generation_id, ordinal, session_id, branch_id, record_id)
      VALUES (?, ?, 0, ?, ?, ?)`)
      .run(opts.sessionId, opts.generationId, opts.sdkSessionId, opts.branchId, userRecordId);
  }

  if (opts.withAssistantAnswer) {
    const asstId = `rec-asst-${opts.generationId}`;
    const asstMsgId = `msg-asst-${opts.generationId}`;
    db.prepare(`INSERT INTO sdk_message_records (record_id, message_id, kind, actor_json, created_at, message_json)
      VALUES (?, ?, 'message', '{}', ?, ?)`)
      .run(asstId, asstMsgId, new Date(now - 400).toISOString(), JSON.stringify({ role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }));
    db.prepare(`INSERT INTO sdk_generation_records (app_session_id, generation_id, ordinal, session_id, branch_id, record_id)
      VALUES (?, ?, 1, ?, ?, ?)`)
      .run(opts.sessionId, opts.generationId, opts.sdkSessionId, opts.branchId, asstId);
  }

  return { ownerPromptId, userRecordId };
}

test('P1 adjacent boot_id blocks stale batch across A -> B(failed persist) -> C', () => {
  const db = createTestDb();
  const bootA = rotateAppBootState(db, 'boot-A', 1000);
  assert.equal(bootA.prev_boot_id, null);

  seedSession(db, 's1');
  persistShutdownBatch(db, {
    shutdownId: 'sd-A',
    bootId: 'boot-A',
    intent: 'restart',
    source: 'app:restart',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    items: [{ processId: 'p1', sessionId: 's1', generationId: 'g1', userDecision: 'approved' }],
    now: 2000,
  });
  assert.equal(activateShutdownBatch(db, 'sd-A', 'completed', 2100), true);

  // Boot B rotates `prev_boot_id = boot-A`, does not consume, fails to persist new batch.
  const bootB = rotateAppBootState(db, 'boot-B', 3000);
  assert.equal(bootB.prev_boot_id, 'boot-A');
  assert.equal(getEligibleAdjacentShutdownBatch(db, 'boot-B', 3100)?.shutdown_id, 'sd-A');

  // Boot C rotates `prev_boot_id = boot-B`: A's batch MUST NOT be picked up.
  const bootC = rotateAppBootState(db, 'boot-C', 4000);
  assert.equal(bootC.prev_boot_id, 'boot-B');
  assert.equal(getEligibleAdjacentShutdownBatch(db, 'boot-C', 4100), null);
  // Stale caller claiming boot-B also rejected.
  assert.equal(getEligibleAdjacentShutdownBatch(db, 'boot-B', 4100), null);
  assert.equal(getAppBootState(db)?.current_boot_id, 'boot-C');
});

test('P1 batch starts unactivated and failed intent upgrade cannot bypass version check', () => {
  const db = createTestDb();
  rotateAppBootState(db, 'boot-1', 1000);
  seedSession(db, 's1');
  const batch = persistShutdownBatch(db, {
    shutdownId: 'sd-upgrade',
    bootId: 'boot-1',
    intent: 'restart',
    source: 'app:restart',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    items: [{ processId: 'p1', sessionId: 's1', generationId: 'g1', userDecision: 'approved' }],
    now: 2000,
  });
  assert.equal(batch.activated, 0);

  // Upgrade before activation succeeds monotonically and never downgrades.
  assert.equal(upgradeShutdownBatchIntent(db, 'sd-upgrade', 'update_install', '2.5.1', 2100).batch?.intent, 'update_install');
  assert.equal(upgradeShutdownBatchIntent(db, 'sd-upgrade', 'quit', '2.5.1', 2200).batch?.intent, 'update_install');

  // Unactivated batch is never eligible on next boot.
  rotateAppBootState(db, 'boot-2', 3000);
  assert.equal(getEligibleAdjacentShutdownBatch(db, 'boot-2', 3100), null);
});

test('P1 mixed batch separates user_decision/drain_status/consume_status and never overwrites vetoed', () => {
  const db = createTestDb();
  rotateAppBootState(db, 'boot-1', 1000);
  seedSession(db, 's1');
  persistShutdownBatch(db, {
    shutdownId: 'sd-mix',
    bootId: 'boot-1',
    intent: 'restart',
    source: 'app:restart',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    items: [
      { processId: 'p1', sessionId: 's1', generationId: 'g-vetoed', userDecision: 'vetoed' },
      { processId: 'p1', sessionId: 's1', generationId: 'g-timeout', userDecision: 'approved' },
      { processId: 'p1', sessionId: 's1', generationId: 'g-ok', userDecision: 'approved' },
    ],
    now: 2000,
  });

  // Drain timeout hits both vetoed and approved items.
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-mix',
    processId: 'p1',
    sessionId: 's1',
    generationId: 'g-vetoed',
    drainStatus: 'drain_timeout',
    hasDurableProof: false,
  });
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-mix',
    processId: 'p1',
    sessionId: 's1',
    generationId: 'g-timeout',
    drainStatus: 'drain_timeout',
    hasDurableProof: false,
  });
  // Late completion after timeout MUST NOT flip back to drained_with_proof.
  assert.equal(recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-mix',
    processId: 'p1',
    sessionId: 's1',
    generationId: 'g-timeout',
    drainStatus: 'drained_with_proof',
    hasDurableProof: true,
  }), false);

  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-mix',
    processId: 'p1',
    sessionId: 's1',
    generationId: 'g-ok',
    drainStatus: 'drained_with_proof',
    hasDurableProof: true,
  });

  const items = new Map(listShutdownBatchItems(db, 'sd-mix').map(i => [i.generation_id, i]));
  assert.equal(items.get('g-vetoed')?.user_decision, 'vetoed');
  assert.equal(items.get('g-vetoed')?.drain_status, 'drain_timeout');
  assert.equal(items.get('g-vetoed')?.consume_status, 'skipped_vetoed');
  assert.equal(items.get('g-timeout')?.drain_status, 'drain_timeout');
  assert.equal(items.get('g-timeout')?.consume_status, 'skipped_drain_timeout');
  assert.equal(items.get('g-ok')?.consume_status, 'pending');
  assert.equal(finalizeBatchIfAllConsumed(db, 'sd-mix'), false);
});

test('P1 drain proof positive: pre-first-packet normal handoff (continuable=0, interrupted_at=NULL)', () => {
  const db = createTestDb();
  const { sdkSessionId, branchId } = seedSession(db, 's-clean');
  seedGeneration(db, {
    sessionId: 's-clean',
    generationId: 'g-clean',
    sdkSessionId,
    branchId,
    withHandoff: true, // continuable=0, interrupted_at=NULL, prepared_json=NULL
    sealed: 1,
  });

  const proof = verifyGenerationDrainProof(db, 's-clean', 'g-clean');
  assert.equal(proof.ok, true, JSON.stringify(proof));
  assert.equal(proof.handedOff, true);
  assert.equal(proof.cleanInterrupted, true);
});

test('P1 drain proof negatives: unsealed, unresolved tail, running, completed', () => {
  const db = createTestDb();

  const s1 = seedSession(db, 's-unsealed');
  seedGeneration(db, { sessionId: 's-unsealed', generationId: 'g1', sdkSessionId: s1.sdkSessionId, branchId: s1.branchId, sealed: 0 });
  assert.equal(verifyGenerationDrainProof(db, 's-unsealed', 'g1').code, 'PARENT_UNSEALED');

  const s2 = seedSession(db, 's-tail');
  seedGeneration(db, { sessionId: 's-tail', generationId: 'g2', sdkSessionId: s2.sdkSessionId, branchId: s2.branchId, withPendingTail: true });
  assert.equal(verifyGenerationDrainProof(db, 's-tail', 'g2').code, 'TAIL_WRITE_UNRESOLVED');

  const s3 = seedSession(db, 's-running');
  seedGeneration(db, { sessionId: 's-running', generationId: 'g3', sdkSessionId: s3.sdkSessionId, branchId: s3.branchId, businessOutcome: 'running', continuable: 0, interruptedAt: null });
  assert.equal(verifyGenerationDrainProof(db, 's-running', 'g3').code, 'STILL_RUNNING');

  const s4 = seedSession(db, 's-done');
  seedGeneration(db, { sessionId: 's-done', generationId: 'g4', sdkSessionId: s4.sdkSessionId, branchId: s4.branchId, businessOutcome: 'completed', withHandoff: true, withAssistantAnswer: true });
  assert.equal(verifyGenerationDrainProof(db, 's-done', 'g4').code, 'ALREADY_COMPLETED');

  const s5 = seedSession(db, 's-prod');
  seedGeneration(db, { sessionId: 's-prod', generationId: 'g5', sdkSessionId: s5.sdkSessionId, branchId: s5.branchId, withActiveProducer: true });
  assert.equal(verifyGenerationDrainProof(db, 's-prod', 'g5').code, 'ACTIVE_PRODUCER');
});

test('P1 post-dispatch stop rejected claim cannot be reopened; undispatched non-stopped auto claim can CAS', () => {
  const db = createTestDb();
  const s1 = seedSession(db, 's-stop');
  seedGeneration(db, { sessionId: 's-stop', generationId: 'g-stop', sdkSessionId: s1.sdkSessionId, branchId: s1.branchId });
  db.prepare(`INSERT INTO session_continue_claims
    (session_id, parent_generation_id, chain_id, owner_prompt_id, reason, from_version, armed_at, expires_at,
     status, child_generation_id, reject_reason, dispatched_at, dispatch_attempts, updated_at)
    VALUES ('s-stop', 'g-stop', 'g-stop', 'p1', 'graceful_restart', '2.5.1', 1000, 9000,
            'rejected', 'c1', 'stop_requested', 1500, 1, 1600)`).run();

  assert.equal(canReopenAutoClaimForManual(db, 's-stop', 'g-stop'), false);
  assert.equal(reopenAutoClaimForManualCAS(db, 's-stop', 'g-stop'), false);

  const s2 = seedSession(db, 's-safe');
  seedGeneration(db, { sessionId: 's-safe', generationId: 'g-safe', sdkSessionId: s2.sdkSessionId, branchId: s2.branchId });
  db.prepare(`INSERT INTO session_continue_claims
    (session_id, parent_generation_id, chain_id, owner_prompt_id, reason, from_version, armed_at, expires_at,
     status, child_generation_id, reject_reason, dispatched_at, dispatch_attempts, updated_at)
    VALUES ('s-safe', 'g-safe', 'g-safe', 'p2', 'graceful_restart', '2.5.1', 1000, 9000,
            'rejected', NULL, 'shutdown_before_start', NULL, 0, 1600)`).run();

  assert.equal(canReopenAutoClaimForManual(db, 's-safe', 'g-safe'), true);
  assert.equal(reopenAutoClaimForManualCAS(db, 's-safe', 'g-safe', Date.now(), 'prep-manual-1'), true);
  const updated = db.prepare('SELECT reason, status, child_generation_id FROM session_continue_claims WHERE session_id=? AND parent_generation_id=?')
    .get('s-safe', 'g-safe') as { reason: string; status: string; child_generation_id: string | null };
  assert.equal(updated.reason, 'manual');
  assert.equal(updated.status, 'claimed');
  assert.ok(updated.child_generation_id !== null);
  const childRow = db.prepare('SELECT origin_kind FROM stream_generations WHERE session_id=? AND generation_id=?')
    .get('s-safe', updated.child_generation_id!) as { origin_kind: string } | undefined;
  assert.equal(childRow?.origin_kind, 'continuation');
});

test('P1 awaiting_choice mutex: abort restores open gate and blocks late proceed; proceed drains once', async () => {
  resetShutdownGateForTests();
  try {
    assert.equal(beginPreparingShutdown('sd-1').ok, true);
    assert.equal(isShutdownBlocked(), true);
    assert.equal(enterAwaitingChoice('sd-1'), true);

    const aborted = abortShutdownChoice('sd-1', 'p1');
    assert.equal(aborted.ok, true);
    assert.equal(getShutdownGateState(), 'open');
    const lateProceed = tryStartProceedingDrain('sd-1', async () => ({
      shutdownId: 'sd-1', processId: 'p1', drained: true, intentPersisted: false,
      requiresUserChoice: false, interruptedSessionIds: [], results: [],
    }));
    assert.equal(lateProceed.ok, false);
    if (!lateProceed.ok) assert.equal(lateProceed.code, 'SHUTDOWN_ABORTED');

    // Second shutdown: proceed wins, duplicate proceed shares single drainPromise, late abort rejected.
    assert.equal(beginPreparingShutdown('sd-2').ok, true);
    assert.equal(enterAwaitingChoice('sd-2'), true);
    let drainRuns = 0;
    const p1 = tryStartProceedingDrain('sd-2', async () => {
      drainRuns += 1;
      await new Promise(r => setTimeout(r, 15));
      return {
        shutdownId: 'sd-2', processId: 'p1', drained: true, intentPersisted: false,
        requiresUserChoice: false, interruptedSessionIds: [], results: [],
      };
    });
    const p2 = tryStartProceedingDrain('sd-2', async () => {
      drainRuns += 1;
      throw new Error('must not run twice');
    });
    assert.equal(p1.ok, true);
    assert.equal(p2.ok, true);
    assert.equal(abortShutdownChoice('sd-2', 'p1').ok, false);
    if (p1.ok && p2.ok) {
      await Promise.all([p1.promise, p2.promise]);
    }
    assert.equal(drainRuns, 1);
  } finally {
    resetShutdownGateForTests();
  }
});

test('P1 pending-collects binds promises by exact generationId', async () => {
  let resolveG1!: () => void;
  let resolveG2!: () => void;
  const g1 = new Promise<void>(r => { resolveG1 = r; });
  const g2 = new Promise<void>(r => { resolveG2 = r; });

  setPendingCollect('sess-x', g1, 'gen-1');
  setPendingCollect('sess-x', g2, 'gen-2');
  try {
    const gens = getPendingCollectGenerations();
    assert.ok(gens.some(g => g.sessionId === 'sess-x' && g.generationId === 'gen-1'));
    assert.ok(gens.some(g => g.sessionId === 'sess-x' && g.generationId === 'gen-2'));

    resolveG1();
    await getPendingCollect('sess-x', 'gen-1');
    deletePendingCollect('sess-x', g1, 'gen-1');

    // gen-2 MUST remain unsettled and distinct from gen-1.
    assert.equal(getPendingCollect('sess-x', 'gen-1'), undefined);
    assert.ok(getPendingCollect('sess-x', 'gen-2'));
    resolveG2();
    await getPendingCollect('sess-x', 'gen-2');
  } finally {
    deletePendingCollect('sess-x');
  }
});

test('P1 continueGenerationInternal enforces update version change, chain budget, and per-item consume', async () => {
  resetShutdownGateForTests();
  const db = createTestDb();
  rotateAppBootState(db, 'boot-1', 1000);

  const s1 = seedSession(db, 's-1');
  const s2 = seedSession(db, 's-2');
  seedGeneration(db, { sessionId: 's-1', generationId: 'g-1', sdkSessionId: s1.sdkSessionId, branchId: s1.branchId, withHandoff: true, sealed: 1 });
  seedGeneration(db, { sessionId: 's-2', generationId: 'g-2', sdkSessionId: s2.sdkSessionId, branchId: s2.branchId, withHandoff: true, sealed: 1 });

  persistShutdownBatch(db, {
    shutdownId: 'sd-update',
    bootId: 'boot-1',
    intent: 'update_install',
    source: 'updater:install',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    accountKey: 'acct-1',
    items: [
      { processId: 'p1', sessionId: 's-1', generationId: 'g-1', userDecision: 'approved' },
      { processId: 'p1', sessionId: 's-2', generationId: 'g-2', userDecision: 'approved' },
    ],
    now: 2000,
    ttlMs: 60_000,
  });
  activateShutdownBatch(db, 'sd-update', 'completed', 2100);
  rotateAppBootState(db, 'boot-2', 3000);

  // Same version -> skipped_version_unchanged.
  const sameVer = await continueGenerationInternal({
    db,
    currentBootId: 'boot-2',
    bootRotationSucceeded: true,
    currentVersion: '2.5.1',
    currentAccountKey: 'acct-1',
    serviceReady: true,
    now: 3100,
    dispatchReserved: async () => ({ started: true }),
  });
  assert.equal(sameVer.skippedReason, 'VERSION_UNCHANGED');
  assert.equal(sameVer.results.length, 2);

  // Fresh batch with bumped version: first item dispatch throws, second MUST still be consumed.
  const s3 = seedSession(db, 's-3');
  const s4 = seedSession(db, 's-4');
  seedGeneration(db, { sessionId: 's-3', generationId: 'g-3', sdkSessionId: s3.sdkSessionId, branchId: s3.branchId, withHandoff: true, sealed: 1 });
  seedGeneration(db, { sessionId: 's-4', generationId: 'g-4', sdkSessionId: s4.sdkSessionId, branchId: s4.branchId, withHandoff: true, sealed: 1 });
  persistShutdownBatch(db, {
    shutdownId: 'sd-bump',
    bootId: 'boot-2',
    intent: 'update_install',
    source: 'updater:install',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    accountKey: 'acct-1',
    items: [
      { processId: 'p1', sessionId: 's-3', generationId: 'g-3', userDecision: 'approved' },
      { processId: 'p1', sessionId: 's-4', generationId: 'g-4', userDecision: 'approved' },
    ],
    now: 4000,
    ttlMs: 60_000,
  });
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-bump', processId: 'p1', sessionId: 's-3', generationId: 'g-3',
    drainStatus: 'drained_with_proof', hasDurableProof: true, now: 4050,
  });
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-bump', processId: 'p1', sessionId: 's-4', generationId: 'g-4',
    drainStatus: 'drained_with_proof', hasDurableProof: true, now: 4050,
  });
  activateShutdownBatch(db, 'sd-bump', 'completed', 4100);
  rotateAppBootState(db, 'boot-3', 5000);

  const bumped = await continueGenerationInternal({
    db,
    currentBootId: 'boot-3',
    bootRotationSucceeded: true,
    currentVersion: '2.5.2',
    currentAccountKey: 'acct-1',
    serviceReady: true,
    now: 5100,
    dispatchReserved: async ({ item }) => {
      if (item.session_id === 's-3') throw new Error('boom-first');
      return { started: true };
    },
  });
  assert.equal(bumped.results.length, 2);
  assert.equal(bumped.results[0].status, 'failed', JSON.stringify(bumped.results));
  assert.equal(bumped.results[1].status, 'claimed', JSON.stringify(bumped.results));

  // First item threw: claim must be rejected, child interrupted, item failed (NOT consumed!).
  const failedClaim = db.prepare('SELECT status FROM session_continue_claims WHERE session_id=? AND parent_generation_id=?')
    .get('s-3', 'g-3') as { status: string };
  assert.equal(failedClaim.status, 'rejected');
  const failedChild = db.prepare('SELECT business_outcome, interrupted_at FROM stream_generations WHERE generation_id=?')
    .get(bumped.results[0].childGenerationId!) as { business_outcome: string; interrupted_at: number | null };
  assert.equal(failedChild.business_outcome, 'interrupted');
  assert.ok(failedChild.interrupted_at !== null);
  const failedItem = db.prepare('SELECT consume_status FROM shutdown_batch_items WHERE shutdown_id=? AND session_id=?')
    .get('sd-bump', 's-3') as { consume_status: string };
  assert.equal(failedItem.consume_status, 'failed');

  // Verify chain-wide budget propagated to both children.
  const child4 = db.prepare('SELECT auto_continue_used FROM stream_generations WHERE generation_id = ?')
    .pluck().get(bumped.results[1].childGenerationId!) as number;
  assert.equal(child4, 1);
});

test('P1 ShutdownCoordinator dedups all 4 entrypoints and escalates monotonically without re-checking vetoed', async () => {
  let shutdownCalls = 0;
  let updateInstalls = 0;
  let restarts = 0;
  let quits = 0;
  let servicesStopped = 0;
  let releaseConfirm!: () => void;
  const confirmBarrier = new Promise<void>(r => { releaseConfirm = r; });

  const coordinator = new ShutdownCoordinator({
    createId: () => 'sd-single',
    getAppVersion: () => '2.5.1',
    confirmShutdown: async () => {
      await confirmBarrier;
      return {
        action: 'confirm',
        approvedKeys: [{ sessionId: 's1', generationId: 'g1' }, { sessionId: 's2', generationId: 'g2' }],
        vetoedKeys: [{ sessionId: 's2', generationId: 'g2' }],
        allowAutoResume: true,
      };
    },
    sendShutdownRequest: async (payload) => {
      shutdownCalls += 1;
      assert.equal(payload.intent, 'update_install');
      assert.deepEqual(payload.approvedGenerationKeys, [{ sessionId: 's1', generationId: 'g1' }]);
      return { drained: true, intentPersisted: true };
    },
    sendShutdownAbort: async () => {},
    stopServices: async () => { servicesStopped += 1; },
    onEnterExiting: () => {},
    executeQuit: () => { quits += 1; },
    executeRestart: () => { restarts += 1; },
    executeUpdateInstall: () => { updateInstalls += 1; },
  });

  const pQuit = coordinator.requestShutdown({ source: 'before-quit', intent: 'quit' });
  const pTray = coordinator.requestShutdown({ source: 'tray.quit', intent: 'quit' });
  const pRestart = coordinator.requestShutdown({ source: 'app:restart', intent: 'restart' });
  const pUpdate = coordinator.requestShutdown({ source: 'updater:install', intent: 'update_install' });
  // Late lower-priority quit MUST NOT downgrade update_install.
  const pLateQuit = coordinator.requestShutdown({ source: 'before-quit', intent: 'quit' });

  releaseConfirm();
  const outcomes = await Promise.all([pQuit, pTray, pRestart, pUpdate, pLateQuit]);

  assert.equal(shutdownCalls, 1);
  assert.equal(servicesStopped, 1);
  assert.equal(updateInstalls, 1);
  assert.equal(restarts, 0);
  assert.equal(quits, 0);
  assert.ok(outcomes.every(o => o.intent === 'update_install'));
});

test('P1 blockers #296: late update_install never reuses restart auth; aborted=true blocks exit; install error resets state', async () => {
  // 1. Late update_install arriving while restart request is in flight: finalize fails -> batchActivated=false.
  let releaseShutdown!: () => void;
  const shutdownBarrier = new Promise<void>(r => { releaseShutdown = r; });
  let finalizeIntentSeen: string | null = null;
  const c1 = new ShutdownCoordinator({
    createId: () => 'sd-late',
    getAppVersion: () => '2.5.1',
    confirmShutdown: async () => ({
      action: 'confirm',
      approvedKeys: [{ sessionId: 's1', generationId: 'g1' }],
      vetoedKeys: [],
      allowAutoResume: true,
    }),
    sendShutdownRequest: async (payload) => {
      assert.equal(payload.intent, 'restart');
      assert.equal(payload.deferActivation, true);
      await shutdownBarrier;
      return { drained: true, intentPersisted: true };
    },
    finalizeShutdownBatch: async (payload) => {
      finalizeIntentSeen = payload.finalIntent;
      return { activated: false };
    },
    sendShutdownAbort: async () => {},
    stopServices: async () => {},
    onEnterExiting: () => {},
    executeQuit: () => {},
    executeRestart: () => {},
    executeUpdateInstall: () => {},
  });
  const pR = c1.requestShutdown({ source: 'app:restart', intent: 'restart' });
  await new Promise(r => setImmediate(r));
  const pU = c1.requestShutdown({ source: 'updater:install', intent: 'update_install' });
  releaseShutdown();
  const [o1] = await Promise.all([pR, pU]);
  assert.equal(finalizeIntentSeen, 'update_install');
  assert.equal(o1.batchActivated, false);

  // 2. aborted: true blocks stopServices and exit actions completely.
  let stoppedOnAbort = false;
  let restartedOnAbort = false;
  const c2 = new ShutdownCoordinator({
    createId: () => 'sd-abort',
    getAppVersion: () => '2.5.1',
    sendShutdownRequest: async () => ({ drained: false, intentPersisted: false, aborted: true }),
    sendShutdownAbort: async () => {},
    stopServices: async () => { stoppedOnAbort = true; },
    onEnterExiting: () => {},
    executeQuit: () => {},
    executeRestart: () => { restartedOnAbort = true; },
    executeUpdateInstall: () => {},
  });
  const abortedOut = await c2.requestShutdown({ source: 'app:restart', intent: 'restart' });
  assert.equal(abortedOut.aborted, true);
  assert.equal(stoppedOnAbort, false);
  assert.equal(restartedOnAbort, false);
  assert.equal(c2.getState(), 'idle');

  // 3. canInstallUpdate=false aborts BEFORE sendShutdownRequest (server never enters draining).
  let sentShutdownBeforePreflight = false;
  let stoppedBeforePreflight = false;
  const c3 = new ShutdownCoordinator({
    createId: () => 'sd-preflight',
    getAppVersion: () => '2.5.1',
    sendShutdownRequest: async () => { sentShutdownBeforePreflight = true; return { drained: true, intentPersisted: false }; },
    sendShutdownAbort: async () => {},
    canInstallUpdate: () => false,
    stopServices: async () => { stoppedBeforePreflight = true; },
    onEnterExiting: () => {},
    executeQuit: () => {},
    executeRestart: () => {},
    executeUpdateInstall: () => { throw new Error('must not run'); },
  });
  const preflightOut = await c3.requestShutdown({ source: 'updater:install', intent: 'update_install' });
  assert.equal(preflightOut.aborted, true);
  assert.equal(preflightOut.error, 'UPDATE_NOT_INSTALLABLE');
  assert.equal(sentShutdownBeforePreflight, false);
  assert.equal(stoppedBeforePreflight, false);
  assert.equal(c3.getState(), 'idle');

  let attempts = 0;
  let fallbackCalled = 0;
  const c4 = new ShutdownCoordinator({
    createId: () => `sd-throw-${++attempts}`,
    getAppVersion: () => '2.5.1',
    sendShutdownRequest: async () => ({ drained: true, intentPersisted: false }),
    sendShutdownAbort: async () => {},
    onInstallFailureFallback: () => { fallbackCalled += 1; },
    stopServices: async () => {},
    onEnterExiting: () => {},
    executeQuit: () => {},
    executeRestart: () => {},
    executeUpdateInstall: () => {
      if (attempts === 1) throw new Error('install-boom');
    },
  });
  await assert.rejects(() => c4.requestShutdown({ source: 'updater:install', intent: 'update_install' }), /install-boom/);
  assert.equal(fallbackCalled, 1);
  assert.equal(c4.getState(), 'idle');
  assert.equal(c4.isRunning(), false);
  const retryOut = await c4.requestShutdown({ source: 'updater:install', intent: 'update_install' });
  assert.equal(retryOut.aborted, false);
  assert.equal(attempts, 2);
});

test('P1 blockers #300: null or mismatched currentAccountKey claims zero and never calls dispatcher', async () => {
  resetShutdownGateForTests();
  const db = createTestDb();
  rotateAppBootState(db, 'boot-acct-1', 1000);
  const s = seedSession(db, 's-acct');
  seedGeneration(db, { sessionId: 's-acct', generationId: 'g-acct', sdkSessionId: s.sdkSessionId, branchId: s.branchId, withHandoff: true, sealed: 1 });
  persistShutdownBatch(db, {
    shutdownId: 'sd-acct',
    bootId: 'boot-acct-1',
    intent: 'restart',
    source: 'app:restart',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    accountKey: 'acct-owner',
    items: [{ processId: 'p1', sessionId: 's-acct', generationId: 'g-acct', userDecision: 'approved' }],
    now: 2000,
    ttlMs: 60_000,
  });
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-acct', processId: 'p1', sessionId: 's-acct', generationId: 'g-acct',
    drainStatus: 'drained_with_proof', hasDurableProof: true, now: 2050,
  });
  activateShutdownBatch(db, 'sd-acct', 'completed', 2100);
  rotateAppBootState(db, 'boot-acct-2', 3000);

  let dispatched = 0;
  const nullRes = await continueGenerationInternal({
    db, currentBootId: 'boot-acct-2', bootRotationSucceeded: true,
    currentVersion: '2.5.1', currentAccountKey: null, serviceReady: true, now: 3100,
    dispatchReserved: async () => { dispatched += 1; return { started: true }; },
  });
  assert.equal(nullRes.skippedReason, 'ACCOUNT_MISSING');
  assert.equal(dispatched, 0);

  const wrongRes = await continueGenerationInternal({
    db, currentBootId: 'boot-acct-2', bootRotationSucceeded: true,
    currentVersion: '2.5.1', currentAccountKey: 'acct-other', serviceReady: true, now: 3100,
    dispatchReserved: async () => { dispatched += 1; return { started: true }; },
  });
  assert.equal(wrongRes.skippedReason, 'ACCOUNT_MISMATCH');
  assert.equal(dispatched, 0);
  assert.equal(db.prepare('SELECT count(*) FROM session_continue_claims').pluck().get(), 0);
});

test('P1 blocker #296: late proceed to aborted shutdownId returns 409 SHUTDOWN_ABORTED', async () => {
  resetShutdownGateForTests();
  const prevToken = process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
  process.env.ZERONE_CRON_SHUTDOWN_TOKEN = 'test-p1-tok';
  try {
    const { POST: shutdownPOST } = await import('@/app/api/chat/shutdown/route');
    const { POST: abortPOST } = await import('@/app/api/chat/shutdown/abort/route');
    assert.equal(beginPreparingShutdown('sd-aborted-http').ok, true);
    assert.equal(enterAwaitingChoice('sd-aborted-http'), true);
    const abortRes = await abortPOST(new Request('http://localhost/api/chat/shutdown/abort', {
      method: 'POST',
      headers: { authorization: 'Bearer test-p1-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ shutdownId: 'sd-aborted-http' }),
    }));
    assert.equal(abortRes.status, 200);
    const lateProceedRes = await shutdownPOST(new Request('http://localhost/api/chat/shutdown', {
      method: 'POST',
      headers: { authorization: 'Bearer test-p1-tok', 'content-type': 'application/json' },
      body: JSON.stringify({ shutdownId: 'sd-aborted-http', proceedWithoutAutoResume: true }),
    }));
    assert.equal(lateProceedRes.status, 409);
    const body = await lateProceedRes.json() as { code?: string; aborted?: boolean };
    assert.equal(body.code, 'SHUTDOWN_ABORTED');
    assert.equal(body.aborted, true);
  } finally {
    if (prevToken === undefined) delete process.env.ZERONE_CRON_SHUTDOWN_TOKEN;
    else process.env.ZERONE_CRON_SHUTDOWN_TOKEN = prevToken;
    resetShutdownGateForTests();
  }
});

test('P1 blocker #302: session.model drift blocks auto-resume with zero claim, zero budget, zero dispatch', async () => {
  resetShutdownGateForTests();
  const db = createTestDb();
  rotateAppBootState(db, 'boot-m1', 1000);
  const s = seedSession(db, 's-model');
  db.prepare(`UPDATE stream_generations SET bound_model = 'test-model' WHERE session_id = 's-model'`).run();
  seedGeneration(db, {
    sessionId: 's-model', generationId: 'g-model', sdkSessionId: s.sdkSessionId, branchId: s.branchId,
    withHandoff: true, sealed: 1,
  });
  db.prepare(`UPDATE stream_generations SET bound_model = 'test-model' WHERE session_id = 's-model' AND generation_id = 'g-model'`).run();
  // Mutate session.model after task generation bound to 'test-model'.
  db.prepare(`UPDATE chat_sessions SET model = 'other-model' WHERE id = 's-model'`).run();

  persistShutdownBatch(db, {
    shutdownId: 'sd-model',
    bootId: 'boot-m1',
    intent: 'restart',
    source: 'app:restart',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    accountKey: 'acct-1',
    items: [{ processId: 'p1', sessionId: 's-model', generationId: 'g-model', userDecision: 'approved' }],
    now: 2000,
    ttlMs: 60_000,
  });
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-model', processId: 'p1', sessionId: 's-model', generationId: 'g-model',
    drainStatus: 'drained_with_proof', hasDurableProof: true, now: 2050,
  });
  activateShutdownBatch(db, 'sd-model', 'completed', 2100);
  rotateAppBootState(db, 'boot-m2', 3000);

  let dispatched = 0;
  const res = await continueGenerationInternal({
    db, currentBootId: 'boot-m2', bootRotationSucceeded: true,
    currentVersion: '2.5.1', currentAccountKey: 'acct-1', serviceReady: true, now: 3100,
    dispatchReserved: async () => { dispatched += 1; return { started: true }; },
  });
  assert.equal(dispatched, 0);
  assert.equal(res.results.length, 1);
  assert.equal(res.results[0].status, 'skipped');
  assert.equal(res.results[0].reason, 'BOUND_MODEL_CHANGED');
  assert.equal(db.prepare('SELECT count(*) FROM session_continue_claims').pluck().get(), 0);
  assert.equal(db.prepare('SELECT auto_continue_used FROM stream_generations WHERE generation_id = ?').pluck().get('g-model'), 0);
});

test('P1 blockers #305: NULL->B account rejected; lost callback preserves completed claim', async () => {
  resetShutdownGateForTests();
  const db = createTestDb();
  rotateAppBootState(db, 'boot-n1', 1000);
  const s = seedSession(db, 's-null-acct');
  seedGeneration(db, { sessionId: 's-null-acct', generationId: 'g-null-acct', sdkSessionId: s.sdkSessionId, branchId: s.branchId, withHandoff: true, sealed: 1 });
  persistShutdownBatch(db, {
    shutdownId: 'sd-null-acct',
    bootId: 'boot-n1',
    intent: 'restart',
    source: 'app:restart',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    accountKey: null,
    items: [{ processId: 'p1', sessionId: 's-null-acct', generationId: 'g-null-acct', userDecision: 'approved' }],
    now: 2000,
    ttlMs: 60_000,
  });
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-null-acct', processId: 'p1', sessionId: 's-null-acct', generationId: 'g-null-acct',
    drainStatus: 'drained_with_proof', hasDurableProof: true, now: 2050,
  });
  activateShutdownBatch(db, 'sd-null-acct', 'completed', 2100);
  rotateAppBootState(db, 'boot-n2', 3000);

  let dispatched = 0;
  const nullToB = await continueGenerationInternal({
    db, currentBootId: 'boot-n2', bootRotationSucceeded: true,
    currentVersion: '2.5.1', currentAccountKey: 'B', serviceReady: true, now: 3100,
    dispatchReserved: async () => { dispatched += 1; return { started: true }; },
  });
  assert.equal(nullToB.skippedReason, 'ACCOUNT_MISSING');
  assert.equal(dispatched, 0);
  assert.equal(db.prepare('SELECT count(*) FROM session_continue_claims').pluck().get(), 0);

  // Completed claim with dispatch_attempts=1 MUST NOT be overwritten when callback throws.
  const s2 = seedSession(db, 's-completed-cb');
  seedGeneration(db, { sessionId: 's-completed-cb', generationId: 'g-completed-cb', sdkSessionId: s2.sdkSessionId, branchId: s2.branchId, withHandoff: true, sealed: 1 });
  persistShutdownBatch(db, {
    shutdownId: 'sd-cb-completed',
    bootId: 'boot-n2',
    intent: 'restart',
    source: 'app:restart',
    fromVersion: '2.5.1',
    globalAutoResume: true,
    accountKey: 'acct-1',
    items: [{ processId: 'p1', sessionId: 's-completed-cb', generationId: 'g-completed-cb', userDecision: 'approved' }],
    now: 4000,
    ttlMs: 60_000,
  });
  recordShutdownItemDrainResult(db, {
    shutdownId: 'sd-cb-completed', processId: 'p1', sessionId: 's-completed-cb', generationId: 'g-completed-cb',
    drainStatus: 'drained_with_proof', hasDurableProof: true, now: 4050,
  });
  activateShutdownBatch(db, 'sd-cb-completed', 'completed', 4100);
  rotateAppBootState(db, 'boot-n3', 5000);

  const cbRes = await continueGenerationInternal({
    db, currentBootId: 'boot-n3', bootRotationSucceeded: true,
    currentVersion: '2.5.1', currentAccountKey: 'acct-1', serviceReady: true, now: 5100,
    dispatchReserved: async ({ childGenerationId }) => {
      db.prepare(`UPDATE session_continue_claims
        SET status = 'completed', dispatched_at = 5150, dispatch_attempts = 1
        WHERE session_id = 's-completed-cb' AND parent_generation_id = 'g-completed-cb'`).run();
      db.prepare(`UPDATE stream_generations
        SET business_outcome = 'completed'
        WHERE session_id = 's-completed-cb' AND generation_id = ?`).run(childGenerationId);
      throw new Error('lost-callback-result');
    },
  });
  assert.equal(cbRes.results[0].status, 'claimed');
  const finalClaim = db.prepare(`SELECT status, reject_reason FROM session_continue_claims
    WHERE session_id = 's-completed-cb' AND parent_generation_id = 'g-completed-cb'`)
    .get() as { status: string; reject_reason: string | null };
  assert.equal(finalClaim.status, 'completed');
  assert.equal(finalClaim.reject_reason, null);
  const reconciledItem = db.prepare(`SELECT consume_status FROM shutdown_batch_items
    WHERE shutdown_id = 'sd-cb-completed' AND session_id = 's-completed-cb'`)
    .get() as { consume_status: string };
  assert.equal(reconciledItem.consume_status, 'consumed');
  const reconciledBatch = db.prepare(`SELECT status FROM shutdown_batches WHERE shutdown_id = 'sd-cb-completed'`)
    .get() as { status: string };
  assert.equal(reconciledBatch.status, 'consumed');
  // Re-consuming MUST NOT record skipped_ineligible.
  const reconsume = await continueGenerationInternal({
    db, currentBootId: 'boot-n3', bootRotationSucceeded: true,
    currentVersion: '2.5.1', currentAccountKey: 'acct-1', serviceReady: true, now: 5200,
    dispatchReserved: async () => { throw new Error('must not dispatch again'); },
  });
  assert.equal(reconsume.batchId, null);
  assert.equal(
    (db.prepare(`SELECT consume_status FROM shutdown_batch_items WHERE shutdown_id = 'sd-cb-completed' AND session_id = 's-completed-cb'`).pluck().get()),
    'consumed',
  );
});

test('#329 escalation during confirmShutdown discards stale quit confirmation and re-prompts update_install', async () => {
  const promptedIntents: string[] = [];
  let installed = 0;
  let releaseFirstPrompt!: () => void;
  const firstPromptGate = new Promise<void>(r => { releaseFirstPrompt = r; });

  const coordinator = new ShutdownCoordinator({
    createId: () => 'sd-reprompt',
    getAppVersion: () => '2.5.1',
    confirmShutdown: async ({ intent }) => {
      promptedIntents.push(intent);
      if (intent === 'quit') {
        await firstPromptGate;
        // User clicks "confirm quit" while update_install already escalated intent.
        return {
          action: 'confirm',
          approvedKeys: [{ sessionId: 's1', generationId: 'g1' }],
          vetoedKeys: [{ sessionId: 's2', generationId: 'g2' }],
          allowAutoResume: false,
        };
      }
      // Second prompt must be update_install; approve only once user confirms it.
      return {
        action: 'confirm',
        approvedKeys: [{ sessionId: 's1', generationId: 'g1' }, { sessionId: 's2', generationId: 'g2' }],
        vetoedKeys: [],
        allowAutoResume: false,
      };
    },
    sendShutdownRequest: async (payload) => {
      assert.equal(payload.intent, 'update_install');
      // Veto from first prompt must be preserved across escalation.
      assert.deepEqual(payload.approvedGenerationKeys, [{ sessionId: 's1', generationId: 'g1' }]);
      return { drained: true, intentPersisted: true };
    },
    sendShutdownAbort: async () => {},
    stopServices: async () => {},
    onEnterExiting: () => {},
    executeQuit: () => { throw new Error('must not quit'); },
    executeRestart: () => { throw new Error('must not restart'); },
    executeUpdateInstall: () => { installed += 1; },
  });

  const pQuit = coordinator.requestShutdown({ source: 'tray.quit', intent: 'quit' });
  await new Promise(r => setImmediate(r));
  const pUpdate = coordinator.requestShutdown({ source: 'updater:install', intent: 'update_install' });
  releaseFirstPrompt();
  const [o1, o2] = await Promise.all([pQuit, pUpdate]);

  assert.deepEqual(promptedIntents, ['quit', 'update_install']);
  assert.equal(installed, 1);
  assert.equal(o1.intent, 'update_install');
  assert.equal(o2.intent, 'update_install');
});
