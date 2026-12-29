import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withSessionWrite } from '../session-store/origins';
import { StreamGenerationStore } from './stream-generations';
import { readSessionBinding, validateParentEligibility, type ContinueGenerationRow } from '../continuation-guards';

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

  getLatestGenerationId(sessionId: string): string | undefined {
    return this.db.prepare('SELECT generation_id FROM stream_generations WHERE session_id=? ORDER BY started_at DESC, rowid DESC LIMIT 1')
      .pluck().get(sessionId) as string | undefined;
  }

  getGeneration(sessionId: string, generationId: string): GenerationMetadataRow | undefined {
    return this.db.prepare('SELECT * FROM stream_generations WHERE session_id=? AND generation_id=?')
      .get(sessionId, generationId) as GenerationMetadataRow | undefined;
  }

  /**
   * Validate a brand-new manual claim and persist claim + child generation C
   * atomically. Retries for an existing claim return its existing row (and C)
   * without requiring the parent to remain latest.
   */
  prepareManualClaim(input: {
    sessionId: string;
    parentGenerationId: string;
    now?: number;
    ttlMs?: number;
  }): PrepareManualClaimResult {
    const now = input.now ?? Date.now();
    const ttlMs = input.ttlMs ?? CONTINUE_CLAIM_TTL_MS;
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new Error('Invalid claim TTL');
    return this.streams.mutateMetadata(input.sessionId, () => {
      const existing = this.getClaim(input.sessionId, input.parentGenerationId);
      if (existing) {
        return {
          claim: existing,
          childStartedAt: existing.child_generation_id
            ? (this.getGeneration(input.sessionId, existing.child_generation_id)?.started_at ?? existing.armed_at)
            : existing.armed_at,
          reused: true,
        };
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

      const childGenerationId = randomUUID();
      const childStartedAt = Math.max(now, parent.started_at + 1);
      const chainId = parent.chain_id || parent.generation_id;
      const sessionBinding = readSessionBinding(this.db, input.sessionId);
      const sessionCwd = sessionBinding
        ? (sessionBinding.sdk_cwd || sessionBinding.working_directory || sessionBinding.workspace_directory || '')
        : '';
      const boundProviderId = parent.bound_provider_id ?? sessionBinding?.provider_id ?? null;
      const boundModel = parent.bound_model ?? sessionBinding?.model ?? null;
      const boundModelSelectionId = parent.bound_model_selection_id ?? sessionBinding?.model_selection_id ?? null;
      const boundCwd = parent.bound_cwd ?? (sessionCwd || null);
      const boundAgentId = parent.bound_agent_id ?? sessionBinding?.agent_id ?? null;

      this.db.prepare('INSERT OR IGNORE INTO stream_session_revisions(session_id, revision) VALUES (?, 0)').run(input.sessionId);
      // Deliberately no session_input_recovery row and no legacy message row:
      // continuation C has no user-authored input of its own.
      this.db.prepare(`INSERT INTO stream_generations(
          session_id, generation_id, state, started_at, origin_kind, chain_id, last_activity_at,
          stop_intent, business_outcome, continuable, auto_continue_used, task_seq, input_version,
          bound_provider_id, bound_model, bound_model_selection_id, bound_cwd, bound_agent_id
        ) VALUES (?, ?, 'running', ?, 'continuation', ?, ?, 'none', 'running', 0, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          input.sessionId, childGenerationId, childStartedAt, chainId, childStartedAt,
          parent.auto_continue_used, parent.task_seq ?? 1, parent.input_version,
          boundProviderId, boundModel, boundModelSelectionId, boundCwd, boundAgentId,
        );
      this.db.prepare('UPDATE stream_session_revisions SET active_generation_id=? WHERE session_id=?')
        .run(childGenerationId, input.sessionId);

      this.db.prepare(`INSERT INTO session_continue_claims(
          session_id, parent_generation_id, chain_id, owner_prompt_id, reason, from_version,
          armed_at, expires_at, status, child_generation_id, updated_at
        ) VALUES (?, ?, ?, ?, 'manual', NULL, ?, ?, 'claimed', ?, ?)`)
        .run(
          input.sessionId, input.parentGenerationId, chainId,
          owner.ownerPromptId,
          now, now + ttlMs, childGenerationId, now,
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
   * Shared CAS gate for first dispatch and restart re-dispatch. Only the caller
   * that flips status claimed -> dispatched may start SDK work. Revalidates stop
   * intent, newer user instructions, pending prompts and expiry atomically.
   */
  dispatchClaim(input: {
    sessionId: string;
    parentGenerationId: string;
    now?: number;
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
      const pendingPermission = this.db.prepare("SELECT 1 FROM permission_requests WHERE session_id=? AND status='pending' LIMIT 1")
        .get(claim.session_id);
      const extraBlock = input.extraBlock?.() ?? null;
      if (pendingPermission || extraBlock) {
        return {
          dispatched: false,
          claim,
          blockCode: pendingPermission ? 'PENDING_PERMISSION' : extraBlock!,
        };
      }

      // Atomic compare-and-swap: concurrent callers cannot both win this UPDATE.
      const updated = this.db.prepare(`UPDATE session_continue_claims
        SET status='dispatched', dispatched_at=?, updated_at=?
        WHERE session_id=? AND parent_generation_id=? AND status='claimed'`)
        .run(now, now, claim.session_id, claim.parent_generation_id);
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
  } {
    return this.streams.mutateMetadata(sessionId, () => {
      const active = this.db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id=?')
        .get(sessionId) as { active_generation_id: string | null } | undefined;
      let targetGenerationId = active?.active_generation_id ?? undefined;
      if (!targetGenerationId || !this.getGeneration(sessionId, targetGenerationId)) {
        targetGenerationId = this.db.prepare("SELECT generation_id FROM stream_generations WHERE session_id=? AND state != 'reconciled' ORDER BY started_at DESC, rowid DESC LIMIT 1")
          .pluck().get(sessionId) as string | undefined;
      }
      if (targetGenerationId) {
        this.db.prepare(`UPDATE stream_generations SET stop_intent='user_cancel', continuable=0
          WHERE session_id=? AND generation_id=?`).run(sessionId, targetGenerationId);
      }

      const activeClaims = this.db.prepare(`SELECT * FROM session_continue_claims
        WHERE session_id=? AND status IN ('claimed','dispatched')`).all(sessionId) as ContinueClaimRow[];
      const revokedChildGenerationIds: string[] = [];
      const pendingChildGenerationIds: string[] = [];
      for (const claim of activeClaims) {
        const child = claim.child_generation_id ? this.getGeneration(sessionId, claim.child_generation_id) : undefined;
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
      if (targetGenerationId || activeClaims.length) this.advanceRevision(sessionId);
      return {
        targetGenerationId: targetGenerationId ?? null,
        revokedChildGenerationIds,
        pendingChildGenerationIds,
      };
    });
  }

  /** Stop-intent persistence failed; fail closed so a retry cannot start C. */
  revokeClaimsAfterStopFailure(sessionId: string, now = Date.now()): number {
    markSessionStopUnresolved(sessionId);
    return withSessionWrite(this.db, () => {
      const result = this.db.prepare(`UPDATE session_continue_claims
        SET status='rejected', reject_reason='stop_intent_persist_failed', updated_at=?
        WHERE session_id=? AND status IN ('claimed','dispatched')`).run(now, sessionId);
      if (result.changes) {
        this.db.prepare('UPDATE stream_session_revisions SET revision=revision+1 WHERE session_id=? AND revision<?')
          .run(sessionId, Number.MAX_SAFE_INTEGER);
      }
      return result.changes;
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
  }

  private advanceRevision(sessionId: string): void {
    this.db.prepare('UPDATE stream_session_revisions SET revision=revision+1 WHERE session_id=? AND revision<?')
      .run(sessionId, Number.MAX_SAFE_INTEGER);
  }
}
