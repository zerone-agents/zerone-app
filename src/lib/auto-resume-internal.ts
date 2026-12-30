import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  getAppBootState,
  getEligibleAdjacentShutdownBatch,
  listShutdownBatchItems,
  markBatchItemConsumeStatus,
  finalizeBatchIfAllConsumed,
  type ShutdownBatchItemRow,
  type ShutdownBatchRow,
} from './db/shutdown-batches';
import { currentContinueClaimOwner } from './db/runtime-owner';
import { bindUnboundPendingSteersInTransaction } from './db/pending-steers';
import { ContinueClaimStore, CONTINUE_CLAIM_TTL_MS, type ContinueClaimRow } from './db/continue-claims';
import { readCurrentSdkBranchId, readGenerationRow, resolveBoundContinuationConfig, validateParentEligibility } from './continuation-guards';
import { computeCurrentSkillsDigest } from './agent-client/skill-binding-digest';
import { resolveAgentRuntimeSnapshot } from './agent-runtime-snapshot';
import { verifyGenerationDrainProof } from './shutdown-proof';
import { isShutdownBlocked } from './shutdown-gate';

export const MAX_AUTO_RETRIES = 1;

export type TrustedAutoResumeReason = 'update_restart' | 'graceful_restart';

export interface AutoResumeCandidateResult {
  sessionId: string;
  generationId: string;
  status: 'claimed' | 'skipped' | 'failed';
  reason: string;
  childGenerationId?: string;
}

/**
 * Safety gate for reopening an existing `session_continue_claims` row for an
 * explicit manual "one-click continue".
 *
 * Per 小 C `#288` & `continue-claims.ts:322-327`: a `rejected` row can ALSO be
 * written AFTER dispatch when stop is requested! Therefore we MUST NEVER reopen
 * `rejected` / `expired` / `uncertain` wholesale. Only provably undispatched,
 * zero-side-effect, non-stopped automatic placeholders may be CAS-handed to
 * manual continue inside the session lock.
 */
export function canReopenAutoClaimForManual(
  db: Database.Database,
  sessionId: string,
  parentGenerationId: string,
): boolean {
  const claim = db.prepare('SELECT * FROM session_continue_claims WHERE session_id = ? AND parent_generation_id = ?')
    .get(sessionId, parentGenerationId) as ContinueClaimRow | undefined;
  if (!claim) return false;
  if (claim.status === 'dispatched' || claim.status === 'completed' || claim.status === 'uncertain') {
    return false;
  }
  if (claim.dispatched_at !== null && claim.dispatched_at !== undefined) return false;
  if (Number(claim.dispatch_attempts ?? 0) > 0) return false;
  if (claim.reason === 'manual') return false;
  if (claim.reject_reason && ['user_cancel', 'stop_requested', 'stop_intent_persist_failed'].includes(claim.reject_reason)) {
    return false;
  }
  const parent = readGenerationRow(db, sessionId, parentGenerationId);
  if (!parent || parent.stop_intent !== 'none') return false;
  return true;
}

/**
 * Inside the session lock, CAS-reopen a provably undispatched auto claim to
 * manual continue. Returns `true` only if this caller won the CAS.
 */
export function reopenAutoClaimForManualCAS(
  db: Database.Database,
  sessionId: string,
  parentGenerationId: string,
  now = Date.now(),
  preparationId?: string | null,
): boolean {
  const tx = db.transaction(() => {
    if (!canReopenAutoClaimForManual(db, sessionId, parentGenerationId)) return false;
    const claim = db.prepare('SELECT * FROM session_continue_claims WHERE session_id = ? AND parent_generation_id = ?')
      .get(sessionId, parentGenerationId) as ContinueClaimRow | undefined;
    if (!claim) return false;

    const owner = currentContinueClaimOwner();
    const expiresAt = now + CONTINUE_CLAIM_TTL_MS;
    let targetChildId = claim.child_generation_id;

    const existingChild = targetChildId ? readGenerationRow(db, sessionId, targetChildId) : undefined;
    const needsFreshChild = !targetChildId
      || (existingChild?.business_outcome === 'interrupted' && existingChild.stop_intent === 'none');
    let freshChild: { targetChildId: string; parent: NonNullable<ReturnType<typeof readGenerationRow>> } | undefined;
    if (needsFreshChild) {
      const parent = readGenerationRow(db, sessionId, parentGenerationId);
      if (!parent) return false;
      const eligibility = validateParentEligibility(db, {
        sessionId,
        parentGenerationId,
        now,
        requireLatest: !existingChild,
        requireReceipt: true,
      });
      if (!eligibility.ok) return false;
      const bound = resolveBoundContinuationConfig(db, sessionId, parent);
      if (!bound.ok) return false;
      targetChildId = randomUUID();
      freshChild = { targetChildId, parent };
    }

    // CAS the claim BEFORE inserting the fresh child/active pointer so a lost
    // CAS commits no orphan generation or active_generation_id mutation.
    const result = db.prepare(`UPDATE session_continue_claims
      SET reason = 'manual',
          status = 'claimed',
          child_generation_id = ?,
          reject_reason = NULL,
          expires_at = ?,
          owner = ?,
          preparation_id = ?,
          updated_at = ?
      WHERE session_id = ? AND parent_generation_id = ?
        AND reason != 'manual'
        AND status IN ('pending', 'expired', 'rejected')
        AND dispatched_at IS NULL
        AND dispatch_attempts = 0
        AND (reject_reason IS NULL OR reject_reason NOT IN ('user_cancel', 'stop_requested', 'stop_intent_persist_failed'))`)
      .run(targetChildId, expiresAt, owner, preparationId ?? null, now, sessionId, parentGenerationId);
    if (result.changes !== 1) return false;

    if (freshChild) {
      const { targetChildId: childId, parent } = freshChild;
      const childStartedAt = Math.max(now, parent.started_at + 1);
      const chainId = parent.chain_id || parent.generation_id;
      const boundBranchId = parent.bound_branch_id || readCurrentSdkBranchId(db, sessionId);
      db.prepare(`INSERT INTO stream_generations
        (session_id, generation_id, state, started_at, origin_kind, stop_intent, business_outcome, continuable,
         chain_id, auto_continue_used, task_seq, input_version, last_activity_at,
         bound_provider_id, bound_model, bound_model_selection_id, bound_cwd, bound_agent_id,
         bound_provider_digest, bound_agent_digest, bound_skill_digest, bound_branch_id)
        VALUES (?, ?, 'running', ?, 'continuation', 'none', 'running', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          sessionId,
          childId,
          childStartedAt,
          chainId,
          parent.auto_continue_used,
          parent.task_seq ?? 1,
          parent.input_version,
          now,
          parent.bound_provider_id,
          parent.bound_model,
          parent.bound_model_selection_id,
          parent.bound_cwd,
          parent.bound_agent_id,
          parent.bound_provider_digest,
          parent.bound_agent_digest,
          parent.bound_skill_digest ?? null,
          boundBranchId ?? null,
        );
      // Mirror continue-claims.ts prepareManualClaim: register the rebuilt child
      // as the active generation and bind steers accepted while it was preparing,
      // so cross-process /interrupt can find and stop the running child.
      db.prepare('UPDATE stream_session_revisions SET active_generation_id = ?, revision = revision + 1 WHERE session_id = ? AND revision < ?')
        .run(childId, sessionId, Number.MAX_SAFE_INTEGER);
      bindUnboundPendingSteersInTransaction(db, sessionId, childId, now);
    }
    return true;
  });
  return tx.immediate();
}

export interface InternalAutoResumeContext {
  db: Database.Database;
  /** Boot ID rotated by THIS server instance at startup. */
  currentBootId: string;
  /** True only when `rotateAppBootState` succeeded for this instance. */
  bootRotationSucceeded: boolean;
  /** Current app version (e.g. from Electron `app.getVersion()`). */
  currentVersion: string;
  /** True only when the server & runtime are ready to accept auto-resume work. */
  serviceReady: boolean;
  /** Current signed-in account key, matched against session account if available. */
  currentAccountKey?: string | null;
  now?: number;
  /**
   * Optional pre-claim lock hook. When provided, `continueGenerationInternal`
   * acquires the session lock BEFORE claiming, creating the child generation,
   * or deducting the chain retry budget so lock contention never blocks manual
   * `/api/chat/continue`.
   */
  acquireLockBeforeClaim?: (sessionId: string) => {
    acquired: boolean;
    lockId?: string;
    release?: () => void;
  };
  /**
   * Optional dispatcher callback invoked after the claim + chain budget are
   * atomically reserved inside SQLite. Defaults to claim-only reservation so
   * unit tests and startup callers can plug in the real runtime runner.
   */
  dispatchReserved?: (reserved: {
    claim: ContinueClaimRow;
    childGenerationId: string;
    reason: TrustedAutoResumeReason;
    batch: ShutdownBatchRow;
    item: ShutdownBatchItemRow;
    holderLockId?: string;
  }) => Promise<{ started: boolean; error?: string }>;
}

/**
 * Check whether the entire task chain has already consumed its one automatic
 * retry budget (`MAX_AUTO_RETRIES = 1`).
 */
export function hasChainExhaustedAutoBudget(db: Database.Database, chainId: string): boolean {
  const maxUsed = db.prepare('SELECT COALESCE(MAX(auto_continue_used), 0) FROM stream_generations WHERE chain_id = ?')
    .pluck().get(chainId) as number;
  return maxUsed >= MAX_AUTO_RETRIES;
}

/**
 * Trusted internal auto-resume entry.
 * NEVER reachable from ordinary HTTP `POST /api/chat/continue` (which stays
 * hard-wired to `reason: 'manual'`).
 */
export async function continueGenerationInternal(
  ctx: InternalAutoResumeContext,
): Promise<{
  batchId: string | null;
  results: AutoResumeCandidateResult[];
  skippedReason?: string;
  bookkeepingPending?: boolean;
}> {
  const now = ctx.now ?? Date.now();
  if (!ctx.bootRotationSucceeded) {
    return { batchId: null, results: [], skippedReason: 'BOOT_ROTATION_NOT_COMPLETED' };
  }
  if (!ctx.serviceReady) {
    return { batchId: null, results: [], skippedReason: 'SERVICE_NOT_READY' };
  }
  if (isShutdownBlocked()) {
    return { batchId: null, results: [], skippedReason: 'SHUTDOWN_IN_PROGRESS' };
  }

  const batch = getEligibleAdjacentShutdownBatch(ctx.db, ctx.currentBootId, now);
  if (!batch) {
    return { batchId: null, results: [], skippedReason: 'NO_ELIGIBLE_ADJACENT_BATCH' };
  }

  const expectedAccount = batch.account_key;
  if (typeof expectedAccount !== 'string' || expectedAccount.length === 0
    || typeof ctx.currentAccountKey !== 'string' || ctx.currentAccountKey.length === 0
    || expectedAccount !== ctx.currentAccountKey) {
    return {
      batchId: batch.shutdown_id,
      results: [],
      skippedReason: (typeof expectedAccount !== 'string' || expectedAccount.length === 0
        || typeof ctx.currentAccountKey !== 'string' || ctx.currentAccountKey.length === 0)
        ? 'ACCOUNT_MISSING'
        : 'ACCOUNT_MISMATCH',
    };
  }
  if (!ctx.dispatchReserved) {
    return { batchId: batch.shutdown_id, results: [], skippedReason: 'DISPATCHER_MISSING' };
  }

  const items = listShutdownBatchItems(ctx.db, batch.shutdown_id);
  const results: AutoResumeCandidateResult[] = [];

  // Update install requires an actual version change.
  if (batch.intent === 'update_install' && ctx.currentVersion === batch.from_version) {
    for (const item of items) {
      if (item.consume_status === 'pending') {
        markBatchItemConsumeStatus(ctx.db, {
          shutdownId: batch.shutdown_id,
          processId: item.process_id,
          sessionId: item.session_id,
          generationId: item.generation_id,
        }, 'skipped_version_unchanged', now);
        results.push({
          sessionId: item.session_id,
          generationId: item.generation_id,
          status: 'skipped',
          reason: 'version_unchanged',
        });
      }
    }
    finalizeBatchIfAllConsumed(ctx.db, batch.shutdown_id, now);
    return { batchId: batch.shutdown_id, results, skippedReason: 'VERSION_UNCHANGED' };
  }

  const reason: TrustedAutoResumeReason = batch.intent === 'update_install'
    ? 'update_restart'
    : 'graceful_restart';

  const claimStore = new ContinueClaimStore(ctx.db);
  let bookkeepingPending = false;

  // Per-item consumption: one item's success or failure NEVER swallows later items.
  for (const item of items) {
    if (item.consume_status !== 'pending') continue;
    if (item.user_decision !== 'approved' || item.drain_status !== 'drained_with_proof' || item.has_durable_proof !== 1) {
      markBatchItemConsumeStatus(ctx.db, {
        shutdownId: batch.shutdown_id,
        processId: item.process_id,
        sessionId: item.session_id,
        generationId: item.generation_id,
      }, item.user_decision === 'vetoed' ? 'skipped_vetoed' : item.drain_status === 'drain_timeout' ? 'skipped_drain_timeout' : 'skipped_ineligible', now);
      results.push({ sessionId: item.session_id, generationId: item.generation_id, status: 'skipped', reason: 'not_approved_or_unproven' });
      continue;
    }

    // Bookkeeping reconciliation only: if a prior attempt already dispatched or
    // completed this claim but failed to mark `consumed`, retry ONLY the item
    // status update — never re-dispatch and never touch collector's lock.
    const existingClaimBeforeChecks = claimStore.getClaim(item.session_id, item.generation_id);
    const isUncertainOrRegisterFailed = !!existingClaimBeforeChecks && (
      existingClaimBeforeChecks.status === 'uncertain'
      || existingClaimBeforeChecks.reject_reason === 'dispatch_register_failed'
      || existingClaimBeforeChecks.reject_reason === 'DISPATCH_UNCERTAIN'
    );
    if (isUncertainOrRegisterFailed) {
      // Never let dispatch_attempts/dispatched_at alone turn an uncertain or
      // known register failure into `consumed`: converge to `failed` with zero
      // redispatch, mirroring settleFailedDispatch's uncertain handling.
      try {
        const childGenerationId = existingClaimBeforeChecks.child_generation_id;
        ctx.db.transaction(() => {
          if (childGenerationId) {
            ctx.db.prepare(`UPDATE stream_generations
              SET interrupted_at = COALESCE(interrupted_at, ?), business_outcome = 'interrupted', continuable = 0
              WHERE session_id = ? AND generation_id = ? AND business_outcome = 'running'`)
              .run(now, item.session_id, childGenerationId);
            ctx.db.prepare('UPDATE stream_session_revisions SET active_generation_id = NULL, revision = revision + 1 WHERE session_id = ? AND active_generation_id = ? AND revision < ?')
              .run(item.session_id, childGenerationId, Number.MAX_SAFE_INTEGER);
          }
          markBatchItemConsumeStatus(ctx.db, {
            shutdownId: batch.shutdown_id,
            processId: item.process_id,
            sessionId: item.session_id,
            generationId: item.generation_id,
          }, 'failed', now);
        }).immediate();
        results.push({
          sessionId: item.session_id,
          generationId: item.generation_id,
          status: 'failed',
          reason: existingClaimBeforeChecks.reject_reason ?? 'CLAIM_UNCERTAIN',
          childGenerationId: childGenerationId ?? undefined,
        });
      } catch (error) {
        bookkeepingPending = true;
        console.warn('[auto-resume] Failed to reconcile uncertain claim as failed:', error);
        results.push({
          sessionId: item.session_id,
          generationId: item.generation_id,
          status: 'failed',
          reason: 'BOOKKEEPING_PENDING',
          childGenerationId: existingClaimBeforeChecks.child_generation_id ?? undefined,
        });
      }
      continue;
    }
    if (existingClaimBeforeChecks && (
      existingClaimBeforeChecks.status === 'completed'
      || existingClaimBeforeChecks.status === 'dispatched'
      || existingClaimBeforeChecks.dispatched_at !== null
      || Number(existingClaimBeforeChecks.dispatch_attempts ?? 0) > 0
    )) {
      try {
        markBatchItemConsumeStatus(ctx.db, {
          shutdownId: batch.shutdown_id,
          processId: item.process_id,
          sessionId: item.session_id,
          generationId: item.generation_id,
        }, 'consumed', now);
        results.push({
          sessionId: item.session_id,
          generationId: item.generation_id,
          status: 'claimed',
          reason: 'RECONCILED_CONSUMED',
          childGenerationId: existingClaimBeforeChecks.child_generation_id ?? undefined,
        });
      } catch (error) {
        bookkeepingPending = true;
        console.warn('[auto-resume] Failed to reconcile pending batch item as consumed:', error);
        results.push({
          sessionId: item.session_id,
          generationId: item.generation_id,
          status: 'claimed',
          reason: 'BOOKKEEPING_PENDING',
          childGenerationId: existingClaimBeforeChecks.child_generation_id ?? undefined,
        });
      }
      continue;
    }

    if (isShutdownBlocked()) {
      results.push({ sessionId: item.session_id, generationId: item.generation_id, status: 'skipped', reason: 'shutdown_in_progress' });
      break;
    }

    const proof = verifyGenerationDrainProof(ctx.db, item.session_id, item.generation_id, { now });
    if (!proof.ok) {
      markBatchItemConsumeStatus(ctx.db, {
        shutdownId: batch.shutdown_id,
        processId: item.process_id,
        sessionId: item.session_id,
        generationId: item.generation_id,
      }, 'skipped_ineligible', now);
      results.push({ sessionId: item.session_id, generationId: item.generation_id, status: 'skipped', reason: proof.code ?? 'proof_failed' });
      continue;
    }

    const parentEligibility = validateParentEligibility(ctx.db, {
      sessionId: item.session_id,
      parentGenerationId: item.generation_id,
      now,
      requireLatest: true,
      requireReceipt: true,
    });
    if (!parentEligibility.ok) {
      markBatchItemConsumeStatus(ctx.db, {
        shutdownId: batch.shutdown_id,
        processId: item.process_id,
        sessionId: item.session_id,
        generationId: item.generation_id,
      }, 'skipped_ineligible', now);
      results.push({ sessionId: item.session_id, generationId: item.generation_id, status: 'skipped', reason: parentEligibility.code });
      continue;
    }

    // Reuse P0 binding verification BEFORE claiming or deducting chain budget.
    const bound = resolveBoundContinuationConfig(ctx.db, item.session_id, parentEligibility.parent);
    if (!bound.ok) {
      markBatchItemConsumeStatus(ctx.db, {
        shutdownId: batch.shutdown_id,
        processId: item.process_id,
        sessionId: item.session_id,
        generationId: item.generation_id,
      }, 'skipped_ineligible', now);
      results.push({ sessionId: item.session_id, generationId: item.generation_id, status: 'skipped', reason: bound.code });
      continue;
    }

    // Verify effective mounted skills digest BEFORE acquiring lock, claiming,
    // or deducting chain retry budget (mirrors manual /api/chat/continue).
    const parentSkillDigest = parentEligibility.parent.bound_skill_digest ?? null;
    if (parentSkillDigest) {
      const sessionRow = ctx.db.prepare(
        'SELECT agent_id, sdk_cwd, working_directory, workspace_directory FROM chat_sessions WHERE id = ?',
      ).get(item.session_id) as {
        agent_id: string | null;
        sdk_cwd: string | null;
        working_directory: string | null;
        workspace_directory: string | null;
      } | undefined;
      const boundAgentId = parentEligibility.parent.bound_agent_id || sessionRow?.agent_id || undefined;
      const runtimeConfig = resolveAgentRuntimeSnapshot(ctx.db, boundAgentId).runtimeConfig;
      const currentSkillDigest = await computeCurrentSkillsDigest({
        cwd: parentEligibility.parent.bound_cwd
          || sessionRow?.sdk_cwd
          || sessionRow?.working_directory
          || sessionRow?.workspace_directory
          || process.cwd(),
        mainAgentId: boundAgentId,
        runtimeConfig,
      });
      if (currentSkillDigest !== parentSkillDigest) {
        markBatchItemConsumeStatus(ctx.db, {
          shutdownId: batch.shutdown_id,
          processId: item.process_id,
          sessionId: item.session_id,
          generationId: item.generation_id,
        }, 'skipped_ineligible', now);
        results.push({ sessionId: item.session_id, generationId: item.generation_id, status: 'skipped', reason: 'BOUND_AGENT_CONFIG_CHANGED' });
        continue;
      }
      // Re-verify shutdown gate after async skill digest check.
      if (isShutdownBlocked()) {
        results.push({ sessionId: item.session_id, generationId: item.generation_id, status: 'skipped', reason: 'shutdown_in_progress' });
        break;
      }
    }

    // Acquire session lock BEFORE claiming, creating the child generation, or
    // deducting the chain retry budget so contention never wedges manual continue.
    let preLock: { acquired: boolean; lockId?: string; release?: () => void } | null = null;
    if (ctx.acquireLockBeforeClaim) {
      preLock = ctx.acquireLockBeforeClaim(item.session_id);
      if (!preLock.acquired) {
        results.push({ sessionId: item.session_id, generationId: item.generation_id, status: 'skipped', reason: 'SESSION_LOCKED' });
        continue;
      }
    }
    const releasePreLock = () => {
      try { preLock?.release?.(); } catch { /* best effort */ }
    };

    // Atomic reservation transaction: re-verify shutdown gate, current_boot_id,
    // global_auto_resume=1, activated=1, adjacent prev_boot_id, chain-wide
    // MAX_AUTO_RETRIES=1, and claim PK.
    const childGenerationId = `gen-${randomUUID()}`;
    const reserveTx = ctx.db.transaction(() => {
      if (isShutdownBlocked()) {
        return { ok: false as const, skipStatus: null, code: 'SHUTDOWN_IN_PROGRESS' };
      }
      const boot = getAppBootState(ctx.db);
      if (!boot || boot.current_boot_id !== ctx.currentBootId || boot.prev_boot_id !== batch.boot_id) {
        return { ok: false as const, skipStatus: 'skipped_ineligible' as const, code: 'BOOT_IDENTITY_CHANGED' };
      }
      const freshBatch = ctx.db.prepare(`SELECT activated, global_auto_resume, account_key, status, expires_at
        FROM shutdown_batches WHERE shutdown_id = ?`).get(batch.shutdown_id) as
        { activated: number; global_auto_resume: number; account_key: string | null; status: string; expires_at: number } | undefined;
      if (!freshBatch || freshBatch.activated !== 1 || freshBatch.global_auto_resume !== 1 || freshBatch.expires_at <= now) {
        return { ok: false as const, skipStatus: 'skipped_ineligible' as const, code: 'BATCH_NOT_ACTIVE' };
      }
      if (typeof freshBatch.account_key !== 'string' || freshBatch.account_key.length === 0
        || typeof ctx.currentAccountKey !== 'string' || ctx.currentAccountKey.length === 0
        || ctx.currentAccountKey !== freshBatch.account_key) {
        return { ok: false as const, skipStatus: 'skipped_ineligible' as const, code: 'ACCOUNT_MISMATCH' };
      }
      const freshItem = ctx.db.prepare(`SELECT consume_status, user_decision, drain_status, has_durable_proof
        FROM shutdown_batch_items
        WHERE shutdown_id = ? AND process_id = ? AND session_id = ? AND generation_id = ?`)
        .get(batch.shutdown_id, item.process_id, item.session_id, item.generation_id) as
        { consume_status: string; user_decision: string; drain_status: string; has_durable_proof: number } | undefined;
      if (!freshItem || freshItem.consume_status !== 'pending' || freshItem.user_decision !== 'approved'
        || freshItem.drain_status !== 'drained_with_proof' || freshItem.has_durable_proof !== 1) {
        return { ok: false as const, skipStatus: 'skipped_ineligible' as const, code: 'ITEM_NOT_PENDING' };
      }

      const parent = parentEligibility.parent;
      const chainId = parent.chain_id ?? parent.generation_id;
      if (hasChainExhaustedAutoBudget(ctx.db, chainId)) {
        return { ok: false as const, skipStatus: 'skipped_budget_exhausted' as const, code: 'AUTO_RETRY_BUDGET_EXHAUSTED' };
      }

      // Unique claim PK prevents dual-startup or manual-continue races.
      const existingClaim = claimStore.getClaim(item.session_id, item.generation_id);
      if (existingClaim) {
        return { ok: false as const, skipStatus: 'skipped_ineligible' as const, code: 'CLAIM_ALREADY_EXISTS' };
      }

      const inserted = ctx.db.prepare(`INSERT INTO session_continue_claims
        (session_id, parent_generation_id, chain_id, owner_prompt_id, reason, from_version, armed_at, expires_at,
         status, child_generation_id, reject_reason, dispatched_at, dispatch_attempts, updated_at, owner, dispatcher, preparation_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'claimed', ?, NULL, NULL, 0, ?, ?, NULL, NULL)`)
        .run(
          item.session_id,
          item.generation_id,
          chainId,
          parentEligibility.owner.ownerPromptId,
          reason,
          batch.from_version,
          now,
          batch.expires_at,
          childGenerationId,
          now,
          ctx.currentBootId,
        );
      if (inserted.changes !== 1) {
        return { ok: false as const, skipStatus: 'skipped_ineligible' as const, code: 'CLAIM_CONFLICT' };
      }

      // Atomically consume the single chain-wide budget on parent AND propagate to child.
      ctx.db.prepare('UPDATE stream_generations SET auto_continue_used = 1 WHERE session_id = ? AND generation_id = ?')
        .run(item.session_id, item.generation_id);
      ctx.db.prepare(`INSERT INTO stream_generations
        (session_id, generation_id, state, started_at, origin_kind, stop_intent, business_outcome, continuable,
         chain_id, auto_continue_used, task_seq, input_version, last_activity_at,
         bound_provider_id, bound_model, bound_model_selection_id, bound_cwd, bound_agent_id,
         bound_provider_digest, bound_agent_digest, bound_skill_digest, bound_branch_id)
        VALUES (?, ?, 'running', ?, 'continuation', 'none', 'running', 0, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          item.session_id,
          childGenerationId,
          now,
          chainId,
          parent.task_seq ?? 1,
          parent.input_version,
          now,
          parent.bound_provider_id,
          parent.bound_model,
          parent.bound_model_selection_id,
          parent.bound_cwd,
          parent.bound_agent_id,
          parent.bound_provider_digest,
          parent.bound_agent_digest,
          parent.bound_skill_digest ?? null,
          parent.bound_branch_id,
        );
      // Point session's active_generation_id to the new child so /api/chat/interrupt
      // immediately finds the resumed generation as an active stop target.
      ctx.db.prepare('UPDATE stream_session_revisions SET active_generation_id = ?, revision = revision + 1 WHERE session_id = ? AND revision < ?')
        .run(childGenerationId, item.session_id, Number.MAX_SAFE_INTEGER);

      const claim = claimStore.getClaim(item.session_id, item.generation_id)!;
      return { ok: true as const, claim };
    });

    let reserved: { ok: true; claim: ContinueClaimRow } | { ok: false; skipStatus: 'skipped_ineligible' | 'skipped_budget_exhausted' | null; code: string };
    try {
      reserved = reserveTx.immediate();
    } catch (err) {
      // Pre-handoff failure (e.g. SQLITE_BUSY / trigger on INSERT session_continue_claims):
      // always release the pre-acquired session lock and reset runtime_status as owner.
      releasePreLock();
      throw err;
    }
    if (!reserved.ok) {
      releasePreLock();
      if (reserved.skipStatus) {
        markBatchItemConsumeStatus(ctx.db, {
          shutdownId: batch.shutdown_id,
          processId: item.process_id,
          sessionId: item.session_id,
          generationId: item.generation_id,
        }, reserved.skipStatus, now);
      }
      results.push({ sessionId: item.session_id, generationId: item.generation_id, status: 'skipped', reason: reserved.code });
      if (reserved.code === 'SHUTDOWN_IN_PROGRESS') break;
      continue;
    }

    const settleFailedDispatch = (claimStatus: 'rejected' | 'uncertain', rejectReason: string): { settled: boolean; reconciledConsumed: boolean } => {
      const tx = ctx.db.transaction(() => {
        // Explicit uncertain failure after `dispatchClaim` flipped to `dispatched`:
        // converge any still-running child orphan, preserve claim as `uncertain`
        // for inspection/replay protection, and mark batch item `failed` (never `consumed`).
        if (claimStatus === 'uncertain') {
          ctx.db.prepare(`UPDATE session_continue_claims
            SET status = 'uncertain', reject_reason = ?, updated_at = ?
            WHERE session_id = ? AND parent_generation_id = ? AND child_generation_id = ?
              AND status IN ('claimed', 'dispatched')`)
            .run(rejectReason, now, item.session_id, item.generation_id, childGenerationId);
          ctx.db.prepare(`UPDATE stream_generations
            SET interrupted_at = ?, business_outcome = 'interrupted', continuable = 0
            WHERE session_id = ? AND generation_id = ? AND business_outcome = 'running'`)
            .run(now, item.session_id, childGenerationId);
          ctx.db.prepare('UPDATE stream_session_revisions SET active_generation_id = NULL, revision = revision + 1 WHERE session_id = ? AND active_generation_id = ? AND revision < ?')
            .run(item.session_id, childGenerationId, Number.MAX_SAFE_INTEGER);
          ctx.db.prepare(`UPDATE shutdown_batch_items
            SET consume_status = 'failed', consumed_at = ?, updated_at = ?
            WHERE shutdown_id = ? AND process_id = ? AND session_id = ? AND generation_id = ? AND consume_status = 'pending'`)
            .run(now, now, batch.shutdown_id, item.process_id, item.session_id, item.generation_id);
          return { settled: true, reconciledConsumed: false };
        }
        // CAS: only rewrite a provably undispatched `claimed` row; if the child
        // already dispatched or completed (e.g. lost callback result), re-read
        // actual claim & child state rather than clobbering or leaving pending.
        const claimUpdate = ctx.db.prepare(`UPDATE session_continue_claims
          SET status = ?, reject_reason = ?, updated_at = ?
          WHERE session_id = ? AND parent_generation_id = ? AND child_generation_id = ?
            AND status = 'claimed' AND dispatched_at IS NULL AND dispatch_attempts = 0`)
          .run(claimStatus, rejectReason, now, item.session_id, item.generation_id, childGenerationId);
        if (claimUpdate.changes !== 1) {
          const freshClaim = ctx.db.prepare(`SELECT status, dispatched_at, dispatch_attempts
            FROM session_continue_claims
            WHERE session_id = ? AND parent_generation_id = ? AND child_generation_id = ?`)
            .get(item.session_id, item.generation_id, childGenerationId) as
            { status: string; dispatched_at: number | null; dispatch_attempts: number } | undefined;
          const freshChild = ctx.db.prepare(`SELECT business_outcome FROM stream_generations
            WHERE session_id = ? AND generation_id = ?`)
            .get(item.session_id, childGenerationId) as { business_outcome: string } | undefined;
          if (freshClaim?.status === 'uncertain') {
            ctx.db.prepare(`UPDATE stream_generations
              SET interrupted_at = ?, business_outcome = 'interrupted', continuable = 0
              WHERE session_id = ? AND generation_id = ? AND business_outcome = 'running'`)
              .run(now, item.session_id, childGenerationId);
            ctx.db.prepare('UPDATE stream_session_revisions SET active_generation_id = NULL, revision = revision + 1 WHERE session_id = ? AND active_generation_id = ? AND revision < ?')
              .run(item.session_id, childGenerationId, Number.MAX_SAFE_INTEGER);
            ctx.db.prepare(`UPDATE shutdown_batch_items
              SET consume_status = 'failed', consumed_at = ?, updated_at = ?
              WHERE shutdown_id = ? AND process_id = ? AND session_id = ? AND generation_id = ? AND consume_status = 'pending'`)
              .run(now, now, batch.shutdown_id, item.process_id, item.session_id, item.generation_id);
            return { settled: true, reconciledConsumed: false };
          }
          const actuallyDispatchedOrCompleted = !!freshClaim && (
            freshClaim.status === 'completed'
            || freshClaim.status === 'dispatched'
            || freshClaim.dispatched_at !== null
            || Number(freshClaim.dispatch_attempts ?? 0) > 0
            || freshChild?.business_outcome === 'completed'
          );
          if (actuallyDispatchedOrCompleted) {
            ctx.db.prepare(`UPDATE shutdown_batch_items
              SET consume_status = 'consumed', consumed_at = ?, updated_at = ?
              WHERE shutdown_id = ? AND process_id = ? AND session_id = ? AND generation_id = ? AND consume_status = 'pending'`)
              .run(now, now, batch.shutdown_id, item.process_id, item.session_id, item.generation_id);
            return { settled: false, reconciledConsumed: true };
          }
          return { settled: false, reconciledConsumed: false };
        }
        ctx.db.prepare(`UPDATE stream_generations
          SET interrupted_at = ?, business_outcome = 'interrupted', continuable = 0
          WHERE session_id = ? AND generation_id = ? AND business_outcome = 'running'`)
          .run(now, item.session_id, childGenerationId);
        ctx.db.prepare('UPDATE stream_session_revisions SET active_generation_id = NULL, revision = revision + 1 WHERE session_id = ? AND active_generation_id = ? AND revision < ?')
          .run(item.session_id, childGenerationId, Number.MAX_SAFE_INTEGER);
        ctx.db.prepare(`UPDATE shutdown_batch_items
          SET consume_status = 'failed', consumed_at = ?, updated_at = ?
          WHERE shutdown_id = ? AND process_id = ? AND session_id = ? AND generation_id = ? AND consume_status = 'pending'`)
          .run(now, now, batch.shutdown_id, item.process_id, item.session_id, item.generation_id);
        return { settled: true, reconciledConsumed: false };
      });
      return tx.immediate();
    };

    let handedOffToCollector = false;
    let dispatch: { started: boolean; error?: string };
    try {
      dispatch = await ctx.dispatchReserved({
        claim: reserved.claim,
        childGenerationId,
        reason,
        batch,
        item,
        holderLockId: preLock?.lockId,
      });
    } catch (error) {
      if (!handedOffToCollector) {
        releasePreLock();
        const outcome = settleFailedDispatch('rejected', 'dispatch_failed');
        results.push({
          sessionId: item.session_id,
          generationId: item.generation_id,
          status: outcome.settled ? 'failed' : (outcome.reconciledConsumed ? 'claimed' : 'failed'),
          reason: outcome.settled
            ? (error instanceof Error ? error.message : 'DISPATCH_FAILED')
            : (outcome.reconciledConsumed ? 'RECONCILED_ALREADY_DISPATCHED_OR_COMPLETED' : 'CLAIM_STATE_UNKNOWN'),
          childGenerationId,
        });
      }
      continue;
    }

    if (!dispatch.started) {
      releasePreLock();
      const isUncertain = dispatch.error === 'DISPATCH_UNCERTAIN';
      const outcome = settleFailedDispatch(isUncertain ? 'uncertain' : 'rejected', dispatch.error ?? 'dispatch_not_started');
      results.push({
        sessionId: item.session_id,
        generationId: item.generation_id,
        status: outcome.settled ? 'failed' : (outcome.reconciledConsumed ? 'claimed' : 'failed'),
        reason: outcome.settled
          ? (dispatch.error ?? 'DISPATCH_NOT_STARTED')
          : (outcome.reconciledConsumed ? 'RECONCILED_ALREADY_DISPATCHED_OR_COMPLETED' : 'CLAIM_STATE_UNKNOWN'),
        childGenerationId,
      });
      continue;
    }

    // Lock ownership has transferred to `collector`; NEVER release it here.
    handedOffToCollector = true;
    try {
      markBatchItemConsumeStatus(ctx.db, {
        shutdownId: batch.shutdown_id,
        processId: item.process_id,
        sessionId: item.session_id,
        generationId: item.generation_id,
      }, 'consumed', now);
    } catch (error) {
      bookkeepingPending = true;
      console.warn('[auto-resume] Failed to mark batch item consumed after collector handoff:', error);
    }

    results.push({
      sessionId: item.session_id,
      generationId: item.generation_id,
      status: 'claimed',
      reason,
      childGenerationId,
    });
  }

  finalizeBatchIfAllConsumed(ctx.db, batch.shutdown_id, now);
  return {
    batchId: batch.shutdown_id,
    results,
    ...(bookkeepingPending ? { bookkeepingPending: true } : {}),
  };
}
