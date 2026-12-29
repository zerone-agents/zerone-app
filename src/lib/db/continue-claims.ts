import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withSessionWrite } from '../session-store/origins';
import { StreamGenerationStore } from './stream-generations';
import { readSessionBinding, readCurrentSdkBranchId, resolveBoundContinuationConfig, validateParentEligibility, type ContinueGenerationRow } from '../continuation-guards';

import { parsePermissionExpiresAt, hasPendingPermissionRequest } from './permission-expiry';
import { currentContinueClaimOwner, isRuntimeOwnerDead } from './runtime-owner';
import {
  acceptPendingSteerInTransaction,
  withdrawPendingSteerInTransaction,
  deliverPendingSteerInTransaction,
  bindUnboundPendingSteersInTransaction,
  hasPendingSteerInTransaction,
  listPendingSteersInTransaction,
  getPendingSteerInTransaction,
  type PendingSteerRow,
} from './pending-steers';
export { parsePermissionExpiresAt, hasPendingPermissionRequest };

export const CONTINUE_CLAIM_TTL_MS = 10 * 60 * 1000;

const unresolvedStopSessions = new Set<string>();

/** Stop intent write failed: block same-process retry until resolved. */
export function markSessionStopUnresolved(sessionId: string): void {
  unresolvedStopSessions.add(sessionId);
}

export function clearSessionStopUnresolved(sessionId: string): void {
  unresolvedStopSessions.delete(sessionId);
}

export function isSessionStopUnresolved(sessionId: string): boolean {
  return unresolvedStopSessions.has(sessionId);
}

export type ContinueClaimStatus =
  | 'pending' | 'claimed' | 'dispatched' | 'completed' | 'expired' | 'rejected' | 'uncertain';

export interface ContinueClaimRow {
  session_id: string;
  parent_generation_id: string;
  chain_id: string;
  owner_prompt_id: string | null;
  reason: 'manual' | 'update_restart' | 'graceful_restart' | 'crash_recovery';
  from_version: string | null;
  armed_at: number;
  expires_at: number;
  status: ContinueClaimStatus;
  child_generation_id: string | null;
  reject_reason: string | null;
  dispatched_at: number | null;
  dispatch_attempts: number;
  updated_at: number | null;
  owner?: string | null;
  dispatcher?: string | null;
  preparation_id?: string | null;
}

export class ContinueClaimError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly httpStatus = 409,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ContinueClaimError';
  }
}

type GenerationMetadataRow = ContinueGenerationRow;

export interface PrepareManualClaimResult {
  claim: ContinueClaimRow;
  childStartedAt: number;
  reused: boolean;
}

export interface DispatchClaimResult {
  dispatched: boolean;
  claim: ContinueClaimRow | undefined;
  blockCode?: string;
}

/**
 * Durable manual continuation claims. The generation state machine is never
 * extended: child registration uses state='running' and user-stop revocation of
 * an unstarted child uses interrupted_at, exactly like uncommitted generations.
 */
export class ContinueClaimStore {
  private readonly streams: StreamGenerationStore;

  constructor(private readonly db: Database.Database) {
    this.streams = new StreamGenerationStore(db);
  }

  getClaim(sessionId: string, parentGenerationId: string): ContinueClaimRow | undefined {
    return this.db.prepare('SELECT * FROM session_continue_claims WHERE session_id=? AND parent_generation_id=?')
      .get(sessionId, parentGenerationId) as ContinueClaimRow | undefined;
  }

  beginPreparation(sessionId: string, parentGenerationId: string, preparationId: string, now = Date.now()): void {
    this.beginPreparationAtomic(sessionId, parentGenerationId, preparationId, now);
  }

  /** Idempotent preparation insert usable inside the session-lock transaction. */
  beginPreparationAtomic(sessionId: string, parentGenerationId: string, preparationId: string, now = Date.now()): void {
    withSessionWrite(this.db, () => {
      // Stale rows from crashed processes must not accrue forever or intercept
      // unrelated later stops.
      this.db.prepare('DELETE FROM session_continue_preparations WHERE started_at < ?')
        .run(now - CONTINUE_CLAIM_TTL_MS * 2);
      this.db.prepare(`INSERT OR IGNORE INTO session_continue_preparations
        (preparation_id, session_id, parent_generation_id, started_at, stop_requested_at)
        VALUES (?, ?, ?, ?, NULL)`)
        .run(preparationId, sessionId, parentGenerationId, now);
    });
  }

  endPreparation(sessionId: string, preparationId: string): void {
    withSessionWrite(this.db, () => {
      this.db.prepare('DELETE FROM session_continue_preparations WHERE session_id=? AND preparation_id=?')
        .run(sessionId, preparationId);
    });
  }

  isPreparationStopped(sessionId: string, preparationId: string): boolean {
    const row = this.db.prepare(`SELECT stop_requested_at FROM session_continue_preparations
      WHERE session_id=? AND preparation_id=?`).get(sessionId, preparationId) as { stop_requested_at: number | null } | undefined;
    return row?.stop_requested_at !== null && row?.stop_requested_at !== undefined;
  }

  getLatestGenerationId(sessionId: string): string | undefined {
    return this.db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? ORDER BY started_at DESC, rowid DESC LIMIT 1')
      .pluck().get(sessionId) as string | undefined;
  }

  getGeneration(sessionId: string, generationId: string): GenerationMetadataRow | undefined {
    return this.db.prepare('SELECT * FROM stream_generations WHERE session_id=? AND generation_id=?')
      .get(sessionId, generationId) as GenerationMetadataRow | undefined;
  }

  markStopUnresolved(sessionId: string, now = Date.now()): void {
    markSessionStopUnresolved(sessionId);
    this.db.prepare(`INSERT INTO session_continue_stop_failures(session_id, unresolved_at)
      VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET unresolved_at=excluded.unresolved_at`)
      .run(sessionId, now);
  }

  clearStopUnresolved(sessionId: string): void {
    clearSessionStopUnresolved(sessionId);
    this.db.prepare('DELETE FROM session_continue_stop_failures WHERE session_id=?').run(sessionId);
  }

  isStopUnresolved(sessionId: string): boolean {
    return isSessionStopUnresolved(sessionId)
      || !!this.db.prepare('SELECT 1 FROM session_continue_stop_failures WHERE session_id=? LIMIT 1').get(sessionId);
  }

  /**
   * Validate a brand-new manual claim and persist claim + child generation C
   * atomically. Retries for an existing claim return its existing row (and C)
   * without requiring the parent to remain latest.
   */
  prepareManualClaim(input: {
    sessionId: string;
    parentGenerationId: string;
    preparationId?: string;
    now?: number;
    ttlMs?: number;
  }): PrepareManualClaimResult {
    const now = input.now ?? Date.now();
    const ttlMs = input.ttlMs ?? CONTINUE_CLAIM_TTL_MS;
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new Error('Invalid claim TTL');
    return this.streams.mutateMetadata(input.sessionId, () => {
      const existing = this.getClaim(input.sessionId, input.parentGenerationId);
      if (existing) {
        // A newer preparation taking over an unexpired claimed row owns future
        // stop revocation; never transfer ownership from completed/dispatched rows.
        if (existing.status === 'claimed' && input.preparationId && existing.expires_at > now) {
          this.db.prepare(`UPDATE session_continue_claims
            SET preparation_id=?, owner=?, updated_at=?
            WHERE session_id=? AND parent_generation_id=? AND status='claimed'`)
            .run(input.preparationId, currentContinueClaimOwner(), now, input.sessionId, input.parentGenerationId);
          return {
            claim: this.getClaim(input.sessionId, input.parentGenerationId)!,
            childStartedAt: existing.child_generation_id
              ? (this.getGeneration(input.sessionId, existing.child_generation_id)?.started_at ?? existing.armed_at)
              : existing.armed_at,
            reused: true,
          };
        }
        return {
          claim: existing,
          childStartedAt: existing.child_generation_id
            ? (this.getGeneration(input.sessionId, existing.child_generation_id)?.started_at ?? existing.armed_at)
            : existing.armed_at,
          reused: true,
        };
      }

      if (this.isStopUnresolved(input.sessionId)) {
        throw new ContinueClaimError('CONTINUE_STOP_UNRESOLVED', 'A previous stop request was not durably recorded; retry stop before continuing', 409, { manualVerificationRequired: true });
      }
      if (hasPendingPermissionRequest(this.db, input.sessionId, now)) {
        throw new ContinueClaimError('PENDING_PERMISSION', 'A permission request is still pending for this session', 409, { manualVerificationRequired: true });
      }

      const eligibility = validateParentEligibility(this.db, {
        sessionId: input.sessionId,
        parentGenerationId: input.parentGenerationId,
        now,
        requireLatest: true,
        requireReceipt: true,
      });
      if (!eligibility.ok) {
        throw new ContinueClaimError(eligibility.code, eligibility.message, 409, eligibility.details);
      }
      const { parent, owner } = eligibility;
      const bound = resolveBoundContinuationConfig(this.db, input.sessionId, parent);
      if (!bound.ok) {
        throw new ContinueClaimError(bound.code, bound.message, 409, bound.details);
      }

      const childGenerationId = randomUUID();
      const childStartedAt = Math.max(now, parent.started_at + 1);
      const chainId = parent.chain_id || parent.generation_id;
      const boundBranchId = parent.bound_branch_id || readCurrentSdkBranchId(this.db, input.sessionId);
      if (!parent.bound_branch_id && boundBranchId) {
        this.db.prepare(`UPDATE stream_generations SET bound_branch_id=? WHERE session_id=? AND generation_id=? AND bound_branch_id IS NULL`)
          .run(boundBranchId, input.sessionId, parent.generation_id);
      }
      const sessionBinding = readSessionBinding(this.db, input.sessionId);
      const sessionCwd = sessionBinding
        ? (sessionBinding.sdk_cwd || sessionBinding.working_directory || sessionBinding.workspace_directory || '')
        : '';
      const boundProviderId = parent.bound_provider_id ?? sessionBinding?.provider_id ?? null;
      const boundModel = parent.bound_model ?? sessionBinding?.model ?? null;
      const boundModelSelectionId = parent.bound_model_selection_id ?? sessionBinding?.model_selection_id ?? null;
      const boundCwd = parent.bound_cwd ?? (sessionCwd || null);
      const boundAgentId = parent.bound_agent_id ?? sessionBinding?.agent_id ?? null;
      const boundProviderDigest = parent.bound_provider_digest ?? null;
      const boundAgentDigest = parent.bound_agent_digest ?? null;

      this.db.prepare('INSERT OR IGNORE INTO stream_session_revisions(session_id, revision) VALUES (?, 0)').run(input.sessionId);
      // Deliberately no session_input_recovery row and no legacy message row:
      // continuation C has no user-authored input of its own.
      this.db.prepare(`INSERT INTO stream_generations(
          session_id, generation_id, state, started_at, origin_kind, chain_id, last_activity_at,
          stop_intent, business_outcome, continuable, auto_continue_used, task_seq, input_version,
          bound_provider_id, bound_model, bound_model_selection_id, bound_cwd, bound_agent_id,
          bound_provider_digest, bound_agent_digest, bound_skill_digest, bound_branch_id
        ) VALUES (?, ?, 'running', ?, 'continuation', ?, ?, 'none', 'running', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          input.sessionId, childGenerationId, childStartedAt, chainId, childStartedAt,
          parent.auto_continue_used, parent.task_seq ?? 1, parent.input_version,
          boundProviderId, boundModel, boundModelSelectionId, boundCwd, boundAgentId,
          boundProviderDigest, boundAgentDigest, (parent as { bound_skill_digest?: string | null }).bound_skill_digest ?? null, boundBranchId,
        );
      this.db.prepare('UPDATE stream_session_revisions SET active_generation_id=? WHERE session_id=?')
        .run(childGenerationId, input.sessionId);
      // Steers accepted while the continuation was preparing had no active
      // generation yet; bind them atomically to the newly created child.
      bindUnboundPendingSteersInTransaction(this.db, input.sessionId, childGenerationId, now);

      this.db.prepare(`INSERT INTO session_continue_claims(
          session_id, parent_generation_id, chain_id, owner_prompt_id, reason, from_version,
          armed_at, expires_at, status, child_generation_id, updated_at, owner, preparation_id
        ) VALUES (?, ?, ?, ?, 'manual', NULL, ?, ?, 'claimed', ?, ?, ?, ?)`)
        .run(
          input.sessionId, input.parentGenerationId, chainId,
          owner.ownerPromptId,
          now, now + ttlMs, childGenerationId, now,
          currentContinueClaimOwner(), input.preparationId ?? null,
        );
      this.advanceRevision(input.sessionId);

      return {
        claim: this.getClaim(input.sessionId, input.parentGenerationId)!,
        childStartedAt,
        reused: false,
      };
    });
  }

  /**
   * A new preparation holding the session lock takes over an unexpired claimed
   * row. Stop revocation from the previous preparation then cannot match it.
   */
  adoptClaimPreparation(sessionId: string, parentGenerationId: string, preparationId: string, now = Date.now()): ContinueClaimRow | undefined {
    return withSessionWrite(this.db, () => {
      this.db.prepare(`UPDATE session_continue_claims
        SET preparation_id=?, owner=?, updated_at=?
        WHERE session_id=? AND parent_generation_id=? AND status='claimed' AND expires_at > ?`)
        .run(preparationId, currentContinueClaimOwner(), now, sessionId, parentGenerationId, now);
      return this.getClaim(sessionId, parentGenerationId);
    });
  }

  /**
   * Revoke only the claim still owned by this exact preparation request and
   * still unexpired/untaken. A stale request resuming after lock expiry must
   * never rewrite a child that was handed off or completed by another request.
   */
  rejectClaimForStoppedPreparation(
    sessionId: string,
    parentGenerationId: string,
    preparationId: string,
    options: { includeDispatched?: boolean; now?: number } = {},
  ): { rejected: boolean; claim: ContinueClaimRow | undefined } {
    const now = options.now ?? Date.now();
    return withSessionWrite(this.db, () => {
      const prep = this.db.prepare(`SELECT stop_requested_at FROM session_continue_preparations
        WHERE session_id=? AND preparation_id=?`).get(sessionId, preparationId) as
        { stop_requested_at: number | null } | undefined;
      if (!prep || prep.stop_requested_at === null) {
        return { rejected: false, claim: this.getClaim(sessionId, parentGenerationId) };
      }
      const owner = currentContinueClaimOwner();
      const result = options.includeDispatched
        ? this.db.prepare(`UPDATE session_continue_claims
            SET status='rejected', reject_reason='stop_requested', updated_at=?
            WHERE session_id=? AND parent_generation_id=? AND status='dispatched'
              AND owner IS ? AND dispatcher IS ? AND preparation_id=? AND expires_at > ?`)
          .run(now, sessionId, parentGenerationId, owner, owner, preparationId, now)
        : this.db.prepare(`UPDATE session_continue_claims
            SET status='rejected', reject_reason='stop_requested', updated_at=?
            WHERE session_id=? AND parent_generation_id=? AND status='claimed'
              AND owner IS ? AND preparation_id=? AND expires_at > ?`)
          .run(now, sessionId, parentGenerationId, owner, preparationId, now);
      if (result.changes === 1) {
        this.finalizeUnstartedChild(sessionId, parentGenerationId, 'stop_requested', now);
      }
      return { rejected: result.changes === 1, claim: this.getClaim(sessionId, parentGenerationId) };
    });
  }

  /**
   * Shared CAS gate for first dispatch and restart re-dispatch. Only the caller
   * that flips status claimed -> dispatched may start SDK work. Revalidates stop
   * intent, newer user instructions, pending prompts and expiry atomically.
   */
  dispatchClaim(input: {
    sessionId: string;
    parentGenerationId: string;
    now?: number;
    /** Session lock held by the dispatching caller; recorded atomically with CAS. */
    holderLockId?: string;
    /** Optional synchronous in-memory check returning a block code when blocked. */
    extraBlock?: () => string | null;
  }): DispatchClaimResult {
    const now = input.now ?? Date.now();
    return this.streams.mutateMetadata(input.sessionId, () => {
      const claim = this.getClaim(input.sessionId, input.parentGenerationId);
      if (!claim || claim.status !== 'claimed' || !claim.child_generation_id) {
        return { dispatched: false, claim };
      }
      if (now >= claim.expires_at) {
        this.updateClaimStatus(claim.session_id, claim.parent_generation_id, 'expired', 'expired', now);
        this.advanceRevision(claim.session_id);
        return { dispatched: false, claim: this.getClaim(claim.session_id, claim.parent_generation_id) };
      }
      if (claim.owner && isRuntimeOwnerDead(claim.owner)) {
        // The process that won the claim is provably gone; never let a later
        // process dispatch its pre-start child on approval or retry timing.
        this.updateClaimStatus(claim.session_id, claim.parent_generation_id, 'rejected', 'child_interrupted', now);
        this.advanceRevision(claim.session_id);
        return {
          dispatched: false,
          claim: this.getClaim(claim.session_id, claim.parent_generation_id),
          blockCode: 'CONTINUE_CHILD_INTERRUPTED_BEFORE_START',
        };
      }
      if (this.isStopUnresolved(claim.session_id)) {
        return { dispatched: false, claim, blockCode: 'CONTINUE_STOP_UNRESOLVED' };
      }
      const child = this.getGeneration(claim.session_id, claim.child_generation_id);
      if (!child) {
        this.updateClaimStatus(claim.session_id, claim.parent_generation_id, 'rejected', 'child_missing', now);
        this.advanceRevision(claim.session_id);
        return {
          dispatched: false,
          claim: this.getClaim(claim.session_id, claim.parent_generation_id),
          blockCode: 'CONTINUE_CHILD_MISSING',
        };
      }
      const parentEligibility = validateParentEligibility(this.db, {
        sessionId: claim.session_id,
        parentGenerationId: claim.parent_generation_id,
        now,
        requireLatest: false,
        requireReceipt: true,
      });
      if (child && (child.stop_intent === 'user_cancel' || (!parentEligibility.ok && parentEligibility.code === 'PARENT_USER_CANCELLED'))) {
        this.updateClaimStatus(claim.session_id, claim.parent_generation_id, 'rejected', 'user_cancel', now);
        this.advanceRevision(claim.session_id);
        return { dispatched: false, claim: this.getClaim(claim.session_id, claim.parent_generation_id), blockCode: 'CONTINUE_REVOKED_BY_STOP' };
      }
      if (child.interrupted_at !== null) {
        // A restart-interrupted pre-start child is not a user cancellation.
        this.updateClaimStatus(claim.session_id, claim.parent_generation_id, 'rejected', 'child_interrupted', now);
        this.advanceRevision(claim.session_id);
        return {
          dispatched: false,
          claim: this.getClaim(claim.session_id, claim.parent_generation_id),
          blockCode: 'CONTINUE_CHILD_INTERRUPTED_BEFORE_START',
        };
      }
      if (!parentEligibility.ok) {
        if (parentEligibility.code === 'PARENT_STILL_ACTIVE') {
          return { dispatched: false, claim, blockCode: parentEligibility.code };
        }
        this.updateClaimStatus(claim.session_id, claim.parent_generation_id, 'rejected', parentEligibility.code.toLowerCase(), now);
        this.advanceRevision(claim.session_id);
        return {
          dispatched: false,
          claim: this.getClaim(claim.session_id, claim.parent_generation_id),
          blockCode: parentEligibility.code,
        };
      }
      const bound = resolveBoundContinuationConfig(this.db, claim.session_id, child);
      if (!bound.ok) {
        this.updateClaimStatus(claim.session_id, claim.parent_generation_id, 'rejected', bound.code.toLowerCase(), now);
        this.advanceRevision(claim.session_id);
        return {
          dispatched: false,
          claim: this.getClaim(claim.session_id, claim.parent_generation_id),
          blockCode: bound.code,
        };
      }
      // Any generation inserted after C is a newer user task / competing turn.
      const childRowid = this.db.prepare('SELECT rowid FROM stream_generations WHERE session_id=? AND generation_id=?')
        .pluck().get(claim.session_id, claim.child_generation_id) as number;
      const newer = this.db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? AND rowid>? AND generation_id<>? LIMIT 1')
        .get(claim.session_id, childRowid, claim.child_generation_id);
      if (newer) {
        this.updateClaimStatus(claim.session_id, claim.parent_generation_id, 'rejected', 'superseded', now);
        this.advanceRevision(claim.session_id);
        return { dispatched: false, claim: this.getClaim(claim.session_id, claim.parent_generation_id), blockCode: 'STALE_EXPECTED_GENERATION' };
      }
      const pendingPermission = hasPendingPermissionRequest(this.db, claim.session_id, now);
      const extraBlock = input.extraBlock?.() ?? null;
      if (pendingPermission || extraBlock) {
        return {
          dispatched: false,
          claim,
          blockCode: pendingPermission ? 'PENDING_PERMISSION' : extraBlock!,
        };
      }

      // Atomic compare-and-swap: concurrent callers cannot both win this UPDATE.
      const dispatcher = currentContinueClaimOwner();
      const updated = this.db.prepare(`UPDATE session_continue_claims
        SET status='dispatched', dispatched_at=?, dispatch_attempts=dispatch_attempts+1, updated_at=?,
          dispatcher=?
        WHERE session_id=? AND parent_generation_id=? AND status='claimed'`)
        .run(now, now, dispatcher, claim.session_id, claim.parent_generation_id);
      if (updated.changes === 1) {
        if (input.holderLockId) {
          // Same transaction as the dispatch CAS: no window where C is dispatched
          // without the holder lock identity visible to cross-process retries.
          this.db.prepare('UPDATE stream_generations SET holder_lock_id=? WHERE session_id=? AND generation_id=?')
            .run(input.holderLockId, claim.session_id, claim.child_generation_id);
        }
        bindUnboundPendingSteersInTransaction(this.db, claim.session_id, claim.child_generation_id, now);
      }
      return {
        dispatched: updated.changes === 1,
        claim: this.getClaim(claim.session_id, claim.parent_generation_id),
      };
    });
  }

  /**
   * Stop-first persistence, called synchronously BEFORE async agent interrupt.
   * Revokes unstarted claimed children so a later CAS dispatch cannot start SDK.
   */
  recordUserStopIntent(sessionId: string, stoppedAt = Date.now()): {
    targetGenerationId: string | null;
    revokedChildGenerationIds: string[];
    pendingChildGenerationIds: string[];
    stoppedPreparationCount?: number;
  } {
    return this.streams.mutateMetadata(sessionId, () => {
      const active = this.db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id=?')
        .get(sessionId) as { active_generation_id: string | null } | undefined;
      let targetGenerationId = active?.active_generation_id ?? undefined;
      let target = targetGenerationId ? this.getGeneration(sessionId, targetGenerationId) : undefined;
      if (!target || !this.isStopEligibleGeneration(sessionId, target)) {
        // Never fall back to a historical handed-off/completed task (for
        // example A after its child C already handed off). Only genuinely
        // in-flight generations can be stop targets.
        targetGenerationId = undefined;
        target = undefined;
      }
      if (targetGenerationId && target) {
        this.db.prepare(`UPDATE stream_generations SET stop_intent='user_cancel', continuable=0
          WHERE session_id=? AND generation_id=?`).run(sessionId, targetGenerationId);
      }

      // Only revoke unstarted claimed children and the dispatched child that is
      // the actual stop target. A completed/handed-off C from an earlier parent
      // must never be rewritten by stopping a later normal turn B.
      const activeClaims = this.db.prepare(`SELECT * FROM session_continue_claims
        WHERE session_id=? AND (status='claimed' OR (status='dispatched' AND child_generation_id=?))`)
        .all(sessionId, targetGenerationId ?? null) as ContinueClaimRow[];
      const revokedChildGenerationIds: string[] = [];
      const pendingChildGenerationIds: string[] = [];
      for (const claim of activeClaims) {
        const child = claim.child_generation_id ? this.getGeneration(sessionId, claim.child_generation_id) : undefined;
        if (claim.status === 'dispatched' && (!child || child.commit_token !== null || child.business_outcome === 'completed')) {
          this.updateClaimStatus(sessionId, claim.parent_generation_id, 'completed', null, stoppedAt);
          continue;
        }
        if (child && child.business_outcome === 'completed' && claim.status !== 'claimed') {
          this.updateClaimStatus(sessionId, claim.parent_generation_id, 'completed', null, stoppedAt);
          continue;
        }
        if (child && child.business_outcome === 'completed' && claim.status === 'claimed') {
          this.updateClaimStatus(sessionId, claim.parent_generation_id, 'completed', null, stoppedAt);
          continue;
        }
        const started = claim.status === 'dispatched' || !!child && (
          this.db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? LIMIT 1')
            .get(sessionId, claim.child_generation_id)
          || child.terminal_seq !== null || child.commit_token !== null
        );
        if (!started) {
          this.updateClaimStatus(sessionId, claim.parent_generation_id, 'rejected', 'user_cancel', stoppedAt);
        }
        if (claim.child_generation_id) {
          if (started) {
            // Pending drain: keep the dispatched claim and do not forge
            // interrupted_at before collector/SDK seals the started generation.
            this.db.prepare(`UPDATE stream_generations SET stop_intent='user_cancel', continuable=0
              WHERE session_id=? AND generation_id=?`).run(sessionId, claim.child_generation_id);
            pendingChildGenerationIds.push(claim.child_generation_id);
          } else {
            this.db.prepare(`UPDATE stream_generations SET interrupted_at=COALESCE(interrupted_at, ?),
                stop_intent='user_cancel', business_outcome='interrupted', continuable=0
              WHERE session_id=? AND generation_id=? AND commit_token IS NULL AND business_outcome != 'completed'`)
              .run(stoppedAt, sessionId, claim.child_generation_id);
            revokedChildGenerationIds.push(claim.child_generation_id);
          }
        }
      }
      // A continuation request may still be preparing (waiting for context or
      // another continuation lock) before any claim/child exists. Record the
      // stop against every active preparation so it aborts after re-checking.
      const stoppedPreparations = this.db.prepare(`UPDATE session_continue_preparations
        SET stop_requested_at=COALESCE(stop_requested_at, ?)
        WHERE session_id=? AND stop_requested_at IS NULL`).run(stoppedAt, sessionId);
      if (targetGenerationId || activeClaims.length) this.advanceRevision(sessionId);
      return {
        targetGenerationId: targetGenerationId ?? null,
        revokedChildGenerationIds,
        pendingChildGenerationIds,
        ...(stoppedPreparations.changes ? { stoppedPreparationCount: stoppedPreparations.changes } : {}),
      };
    });
  }

  /** Stop-intent persistence failed; fail closed so a retry cannot start C. */
  revokeClaimsAfterStopFailure(sessionId: string, now = Date.now()): number {
    this.markStopUnresolved(sessionId, now);
    return withSessionWrite(this.db, () => {
      const claims = this.db.prepare(`SELECT * FROM session_continue_claims
        WHERE session_id=? AND status IN ('claimed','dispatched')`).all(sessionId) as ContinueClaimRow[];
      const result = this.db.prepare(`UPDATE session_continue_claims
        SET status='rejected', reject_reason='stop_intent_persist_failed', updated_at=?
        WHERE session_id=? AND status IN ('claimed','dispatched')`).run(now, sessionId);
      for (const claim of claims) {
        this.finalizeUnstartedChild(sessionId, claim.parent_generation_id, 'stop_intent_persist_failed', now);
      }
      if (result.changes) {
        this.db.prepare('UPDATE stream_session_revisions SET revision=revision+1 WHERE session_id=? AND revision<?')
          .run(sessionId, Number.MAX_SAFE_INTEGER);
      }
      return result.changes;
    });
  }


  /** Accept one durable per-queue-item steer intent (idempotent by stable item id). */
  acceptPendingSteer(sessionId: string, itemId: string, generationId: string | null | undefined, now = Date.now()): boolean {
    return withSessionWrite(this.db, () => acceptPendingSteerInTransaction(this.db, sessionId, itemId, generationId, now));
  }

  /** Withdraw exactly one still-pending queue item; late/duplicate withdrawals are no-ops. */
  withdrawPendingSteer(sessionId: string, itemId: string, now = Date.now()): PendingSteerRow | undefined {
    return withSessionWrite(this.db, () => withdrawPendingSteerInTransaction(this.db, sessionId, itemId, now));
  }

  withdrawSinglePendingSteer(sessionId: string, now = Date.now()): PendingSteerRow | undefined {
    const pending = listPendingSteersInTransaction(this.db, sessionId);
    if (pending.length !== 1) return undefined;
    return this.withdrawPendingSteer(sessionId, pending[0].item_id, now);
  }

  listPendingSteers(sessionId: string): PendingSteerRow[] {
    return listPendingSteersInTransaction(this.db, sessionId);
  }

  getPendingSteer(sessionId: string, itemId: string): PendingSteerRow | undefined {
    return getPendingSteerInTransaction(this.db, sessionId, itemId);
  }

  hasPendingSteer(sessionId: string): boolean {
    if (hasPendingSteerInTransaction(this.db, sessionId)) return true;
    return !!this.db.prepare(`SELECT 1 FROM stream_generations
      WHERE session_id=? AND pending_steer>0 LIMIT 1`).get(sessionId);
  }

  /** Delivery of one accepted input clears only its own pending steer marker. */
  deliverPendingSteer(sessionId: string, itemId: string, generationId: string, now = Date.now()): boolean {
    return withSessionWrite(this.db, () => deliverPendingSteerInTransaction(this.db, sessionId, itemId, generationId, now));
  }

  /** Bind steers accepted while a generation/session was preparing, atomically with registration. */
  bindPreparedPendingSteers(sessionId: string, generationId: string, now = Date.now()): number {
    return withSessionWrite(this.db, () => bindUnboundPendingSteersInTransaction(this.db, sessionId, generationId, now));
  }

  /**
   * Reject a claim only if it is still the exact claimed snapshot we observed.
   * A concurrent dispatcher/owner transition wins the CAS and this call leaves
   * the live child completely untouched.
   */
  rejectClaimIfCurrent(
    sessionId: string,
    parentGenerationId: string,
    expected: { owner: string | null; childGenerationId: string | null },
    reason: string,
    now = Date.now(),
  ): { rejected: boolean; claim: ContinueClaimRow | undefined } {
    return withSessionWrite(this.db, () => {
      const result = this.db.prepare(`UPDATE session_continue_claims
        SET status='rejected', reject_reason=?, updated_at=?
        WHERE session_id=? AND parent_generation_id=? AND status='claimed'
          AND owner IS ? AND child_generation_id IS ?`)
        .run(reason, now, sessionId, parentGenerationId, expected.owner, expected.childGenerationId);
      if (result.changes === 1) {
        this.finalizeUnstartedChild(sessionId, parentGenerationId, reason, now);
      }
      return {
        rejected: result.changes === 1,
        claim: this.getClaim(sessionId, parentGenerationId),
      };
    });
  }

  /**
   * A continuation refused after its root lease/producer was created (for
   * example the session was archived or deleted before the first outbound
   * request) must not leave C looking like a running active generation.
   * This is deliberately narrower than started-operation rollback: only an
   * uncommitted, operation-free C is finalized here.
   */
  finalizeRefusedContinuation(sessionId: string, childGenerationId: string, reason: string, now = Date.now()): boolean {
    return withSessionWrite(this.db, () => {
      let changed = false;
      const claim = this.db.prepare('SELECT * FROM session_continue_claims WHERE session_id=? AND child_generation_id=?')
        .get(sessionId, childGenerationId) as ContinueClaimRow | undefined;
      if (claim && (claim.status === 'claimed' || claim.status === 'dispatched')) {
        const updated = this.db.prepare(`UPDATE session_continue_claims
          SET status='rejected', reject_reason=?, updated_at=?
          WHERE session_id=? AND parent_generation_id=? AND status IN ('claimed','dispatched')`)
          .run(reason, now, sessionId, claim.parent_generation_id);
        changed = updated.changes > 0 || changed;
      }
      const child = this.getGeneration(sessionId, childGenerationId);
      if (!child) return changed;
      // Runs from settlement after the stream's terminal observation: never
      // commit/handoff a refused continuation, and clear active inventory even
      // though terminal_seq was already recorded by the stream lifecycle.
      const finalized = this.db.prepare(`UPDATE stream_generations SET interrupted_at=COALESCE(interrupted_at, ?),
          state='reconciled', reconciled_at=COALESCE(reconciled_at, ?),
          business_outcome='interrupted', continuable=0
        WHERE session_id=? AND generation_id=? AND commit_token IS NULL`)
        .run(now, now, sessionId, childGenerationId);
      if (finalized.changes) {
        changed = true;
        this.db.prepare(`UPDATE stream_session_revisions SET active_generation_id=NULL
          WHERE session_id=? AND active_generation_id=?`).run(sessionId, childGenerationId);
      }
      if (changed) this.advanceRevision(sessionId);
      return changed;
    });
  }

  setClaimStatus(sessionId: string, parentGenerationId: string, status: ContinueClaimStatus, reason?: string, now = Date.now()): void {
    withSessionWrite(this.db, () => {
      this.updateClaimStatus(sessionId, parentGenerationId, status, reason ?? null, now);
    });
  }

  markCompletedOutcome(sessionId: string, generationId: string): void {
    withSessionWrite(this.db, () => {
      this.db.prepare(`UPDATE stream_generations SET business_outcome='completed', continuable=0
        WHERE session_id=? AND generation_id=?`).run(sessionId, generationId);
    });
  }

  private updateClaimStatus(sessionId: string, parentGenerationId: string, status: ContinueClaimStatus, reason: string | null, now: number): void {
    this.db.prepare(`UPDATE session_continue_claims SET status=?, reject_reason=?, updated_at=?
      WHERE session_id=? AND parent_generation_id=?`).run(status, reason, now, sessionId, parentGenerationId);
    if (status === 'rejected' || status === 'expired') {
      this.finalizeUnstartedChild(sessionId, parentGenerationId, reason ?? status, now, status === 'rejected' && reason === 'user_cancel');
    }
  }

  /** Is this generation genuinely in-flight (not historical handed-off/completed)? */
  private isStopEligibleGeneration(sessionId: string, row: ContinueGenerationRow): boolean {
    if (row.commit_token !== null) return false;
    if (row.business_outcome === 'completed') return false;
    if (row.state === 'persisted-awaiting-reconciliation' || row.state === 'reconciled') return false;
    if (row.stop_intent === 'user_cancel' && row.interrupted_at !== null) return false;
    // A claimed pre-start child is in-flight; a dispatched/owned producer or an
    // active uncommitted running generation is in-flight as well.
    const childClaim = this.db.prepare(`SELECT status FROM session_continue_claims
      WHERE session_id=? AND child_generation_id=? AND status IN ('claimed','dispatched') LIMIT 1`)
      .get(sessionId, row.generation_id);
    if (childClaim) return true;
    if (row.origin_kind === 'continuation') {
      const parentClaim = this.db.prepare(`SELECT status FROM session_continue_claims
        WHERE session_id=? AND child_generation_id=? LIMIT 1`).get(sessionId, row.generation_id);
      if (parentClaim) return false;
    }
    return row.interrupted_at === null || row.terminal_seq !== null;
  }

  /**
   * Definite pre-start rejection/expiry must not leave C looking running or
   * selected as active inventory. Reuses the same transaction/pointer update
   * for every rejection path.
   */
  finalizeUnstartedChild(
    sessionId: string,
    parentGenerationId: string,
    reason: string,
    now = Date.now(),
    userCancel = false,
  ): boolean {
    const claim = this.getClaim(sessionId, parentGenerationId);
    const childId = claim?.child_generation_id;
    if (!childId) return false;
    const child = this.getGeneration(sessionId, childId);
    if (!child) return false;
    const started = !!this.db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? LIMIT 1')
      .get(sessionId, childId)
      || !!this.db.prepare('SELECT 1 FROM sdk_generation_operations WHERE app_session_id=? AND generation_id=? LIMIT 1')
      .get(sessionId, childId)
      || child.terminal_seq !== null || child.commit_token !== null;
    if (started) return false;
    const updated = this.db.prepare(`UPDATE stream_generations SET interrupted_at=COALESCE(interrupted_at, ?),
        state='reconciled', reconciled_at=COALESCE(reconciled_at, ?),
        stop_intent=CASE WHEN ? THEN 'user_cancel' ELSE stop_intent END,
        business_outcome='interrupted', continuable=0
      WHERE session_id=? AND generation_id=? AND commit_token IS NULL AND business_outcome != 'completed'`)
      .run(now, now, userCancel ? 1 : 0, sessionId, childId);
    if (!updated.changes) return false;
    this.db.prepare(`UPDATE stream_session_revisions SET active_generation_id=?
      WHERE session_id=? AND (active_generation_id=? OR active_generation_id IS NULL)`)
      .run(parentGenerationId, sessionId, childId);
    this.db.prepare(`UPDATE stream_session_revisions SET revision=revision+1 WHERE session_id=? AND revision<?`)
      .run(sessionId, Number.MAX_SAFE_INTEGER);
    return true;
  }

  private advanceRevision(sessionId: string): void {
    this.db.prepare('UPDATE stream_session_revisions SET revision=revision+1 WHERE session_id=? AND revision<?')
      .run(sessionId, Number.MAX_SAFE_INTEGER);
  }
}
