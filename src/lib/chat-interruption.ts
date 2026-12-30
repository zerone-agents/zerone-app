import type Database from 'better-sqlite3';
import {
  getLatestGenerationId,
  isCleanInterruptedManualResume,
  readGenerationRow,
  validateParentEligibility,
  type ContinueGenerationRow,
} from './continuation-guards';
import { inspectGenerationTranscript } from './session-store/generation';
import { canReopenAutoClaimForManual } from './auto-resume-internal';
import type { ContinueClaimRow } from './db/continue-claims';

/**
 * UI-facing projection of the latest durable generation after an interruption.
 *
 * The chat history only contains message bodies, so a cleanly interrupted turn
 * used to render as a blank assistant bubble with a duration and no way to
 * recover. This projection restores the missing piece: it maps the durable
 * generation state (not display history) to an explicit interruption notice
 * plus the information the renderer needs to offer a guarded manual continue.
 *
 * It NEVER decides eligibility by itself: `/api/chat/continue` still re-runs
 * the full safety validation. `manualVerificationRequired` only explains why
 * the task was not auto-resumed so the UI does not present a fragment as final.
 */
export interface ChatInterruptionState {
  /** Durable generation id to pass as expectedGenerationId on continue. */
  generationId: string;
  interruptedAt: number | null;
  /** Assistant text exists without normal-end evidence: never treat as final. */
  hasPartialOutput: boolean;
  /** Auto-resume refused on safety grounds; manual verification is required. */
  manualVerificationRequired: boolean;
  /** Latest shutdown-batch consume outcome for this generation, if any. */
  autoResumeStatus: string | null;
  /** Claim is uncertain/already-dispatched: continue will be refused, warn before click. */
  claimNeedsManualVerification: boolean;
}

/**
 * An automatic dispatch CAS write can fail after child C was reserved: C stays
 * in `stream_generations` as an interrupted, unsealed, never-started row while
 * the claim is rejected with dispatch_attempts=0. Passing C to /continue fails
 * with PARENT_UNSEALED_MANUAL_REQUIRED, whereas P (the real parent) is manually
 * continuable via the existing claim-reopen path.
 *
 * Redirect ONLY when every fact is provable; otherwise keep the child and let
 * the server refuse. `uncertain` claims never redirect and never re-dispatch.
 */
function resolveUndispatchedChildParent(
  db: Database.Database,
  sessionId: string,
  child: ContinueGenerationRow,
): ContinueGenerationRow | undefined {
  if (child.origin_kind !== 'continuation') return undefined;
  if (child.stop_intent !== 'none' || child.business_outcome !== 'interrupted') return undefined;
  const claim = db.prepare('SELECT * FROM session_continue_claims WHERE session_id=? AND child_generation_id=?')
    .get(sessionId, child.generation_id) as ContinueClaimRow | undefined;
  if (!claim || claim.status !== 'rejected') return undefined;
  // Reuse the exact manual-recovery gate (rejects uncertain, dispatched_at,
  // dispatch_attempts>0, stop/cancel reject reasons, manual reason, user stop).
  if (!canReopenAutoClaimForManual(db, sessionId, claim.parent_generation_id)) return undefined;

  const parent = readGenerationRow(db, sessionId, claim.parent_generation_id);
  if (!parent || parent.session_id !== child.session_id) return undefined;
  // Lineage / ownership match: same session and same chain, and the parent is
  // itself an interrupted, non-cancelled, non-completed task.
  if (child.chain_id !== parent.chain_id) return undefined;
  if (parent.stop_intent !== 'none'
    || (parent.business_outcome !== 'interrupted' && parent.interrupted_at === null)) return undefined;

  // Child provably zero-dispatch / zero side effects.
  const activePointer = db.prepare('SELECT active_generation_id FROM stream_session_revisions WHERE session_id=?')
    .pluck().get(sessionId) as string | null | undefined;
  if (activePointer === child.generation_id) return undefined;
  const sealed = db.prepare('SELECT sealed FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?')
    .get(sessionId, child.generation_id) as { sealed: number } | undefined;
  if (sealed?.sealed === 1) return undefined;
  if (db.prepare('SELECT 1 FROM sdk_operation_journal WHERE app_session_id=? AND generation_id=? LIMIT 1')
    .get(sessionId, child.generation_id)) return undefined;
  if (db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? AND ended=0 LIMIT 1')
    .get(sessionId, child.generation_id)) return undefined;
  const childTranscript = inspectGenerationTranscript(db, { appSessionId: sessionId, generationId: child.generation_id });
  if (childTranscript.hasAssistantText || childTranscript.hasFinalAnswer || childTranscript.hasToolActivity
    || childTranscript.blockingToolCode || childTranscript.hasFailureEvidence) return undefined;

  // Parent must pass the real manual-continuation eligibility check (receipt,
  // branch, seal, origin, state) — banner never offers a doomed target.
  const parentEligibility = validateParentEligibility(db, {
    sessionId,
    parentGenerationId: parent.generation_id,
    requireLatest: false,
    requireReceipt: true,
  });
  return parentEligibility.ok ? parent : undefined;
}

export function readChatInterruptionState(
  db: Database.Database,
  sessionId: string,
): ChatInterruptionState | null {
  const generationId = getLatestGenerationId(db, sessionId);
  if (!generationId) return null;
  const row = readGenerationRow(db, sessionId, generationId);
  if (!row) return null;
  // Deliberate user stops/cancels must not be offered for automatic restart;
  // they keep their existing stopped rendering instead of a continue prompt.
  if (row.stop_intent === 'user_cancel') return null;
  if (row.business_outcome === 'completed' || row.business_outcome === 'failed') return null;
  const interrupted = row.interrupted_at !== null || row.business_outcome === 'interrupted';
  if (!interrupted) return null;

  const target = resolveUndispatchedChildParent(db, sessionId, row) ?? row;
  const transcript = inspectGenerationTranscript(db, { appSessionId: sessionId, generationId: target.generation_id });
  const cleanInterrupted = isCleanInterruptedManualResume(db, sessionId, target.generation_id);
  const batch = db.prepare(`SELECT i.consume_status AS status
    FROM shutdown_batch_items i
    JOIN shutdown_batches b ON b.shutdown_id = i.shutdown_id
    WHERE i.session_id = ? AND i.generation_id = ?
    ORDER BY b.batch_seq DESC LIMIT 1`).get(sessionId, target.generation_id) as { status: string } | undefined;

  const uncertainClaim = db.prepare(`SELECT 1 FROM session_continue_claims
    WHERE session_id=? AND (child_generation_id=? OR parent_generation_id=?)
      AND (status='uncertain' OR reject_reason='DISPATCH_UNCERTAIN') LIMIT 1`)
    .get(sessionId, target.generation_id, target.generation_id);

  return {
    generationId: target.generation_id,
    interruptedAt: row.interrupted_at ?? null,
    hasPartialOutput: transcript.hasAssistantText && !transcript.hasFinalAnswer,
    manualVerificationRequired: !cleanInterrupted,
    autoResumeStatus: batch?.status ?? null,
    claimNeedsManualVerification: Boolean(uncertainClaim),
  };
}
