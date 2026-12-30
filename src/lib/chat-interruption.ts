import type Database from 'better-sqlite3';
import {
  getLatestGenerationId,
  isCleanInterruptedManualResume,
  readGenerationRow,
} from './continuation-guards';
import { inspectGenerationTranscript } from './session-store/generation';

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
 * the task was not auto-resumed (e.g. partial assistant output without
 * normal-end evidence) so the UI does not present a fragment as a final reply.
 */
export interface ChatInterruptionState {
  /** Durable parent generation id; required as expectedGenerationId on continue. */
  generationId: string;
  interruptedAt: number | null;
  /** Assistant text exists without normal-end evidence: never treat as final. */
  hasPartialOutput: boolean;
  /** Auto-resume refused on safety grounds; manual verification is required. */
  manualVerificationRequired: boolean;
  /** Latest shutdown-batch consume outcome for this generation, if any. */
  autoResumeStatus: string | null;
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

  const transcript = inspectGenerationTranscript(db, { appSessionId: sessionId, generationId });
  const cleanInterrupted = isCleanInterruptedManualResume(db, sessionId, generationId);
  const batch = db.prepare(`SELECT i.consume_status AS status
    FROM shutdown_batch_items i
    JOIN shutdown_batches b ON b.shutdown_id = i.shutdown_id
    WHERE i.session_id = ? AND i.generation_id = ?
    ORDER BY b.batch_seq DESC LIMIT 1`).get(sessionId, generationId) as { status: string } | undefined;

  return {
    generationId,
    interruptedAt: row.interrupted_at ?? null,
    hasPartialOutput: transcript.hasAssistantText && !transcript.hasFinalAnswer,
    manualVerificationRequired: !cleanInterrupted,
    autoResumeStatus: batch?.status ?? null,
  };
}
