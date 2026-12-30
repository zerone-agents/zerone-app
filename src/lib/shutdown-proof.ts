import type Database from 'better-sqlite3';
import {
  getLatestGenerationId,
  hasDurableHandoff,
  isCleanInterruptedManualResume,
  isGenerationBranchStillCurrent,
  readGenerationRow,
  readLastEffectiveUserInstructionRecordId,
  resolveOwnerPromptProof,
} from './continuation-guards';
import { hasPendingPermissionRequest } from './db/permission-expiry';
import { lookupReceipt } from './session-store/receipts';
import { inspectGenerationTranscript } from './session-store/generation';
import { getPendingQuestions } from './question-registry';

export interface GenerationDrainProofResult {
  ok: boolean;
  code: string | null;
  reason?: string;
  handedOff: boolean;
  sealed: boolean;
  cleanInterrupted: boolean;
}

/**
 * Per-generation durable proof verifier aligned with `4ce01d8` and 小 C `#292`:
 * - `committed` receipt status is read via `lookupReceipt` return value.
 * - `user` role proof is verified via `resolveOwnerPromptProof`.
 * - Branches on `hasDurableHandoff`: pre-handoff checks `prepared_json IS NOT NULL`;
 *   post-handoff checks `sdk_generation_records` (since `handoffGeneration` clears `prepared_json`).
 * - Positively confirms interrupted/stopped and explicitly excludes `running`.
 */
export function verifyGenerationDrainProof(
  db: Database.Database,
  sessionId: string,
  generationId: string,
  options: { now?: number; requireLatest?: boolean } = {},
): GenerationDrainProofResult {
  const now = options.now ?? Date.now();
  const row = readGenerationRow(db, sessionId, generationId);
  if (!row) {
    return { ok: false, code: 'PARENT_NOT_FOUND', handedOff: false, sealed: false, cleanInterrupted: false };
  }

  const handedOff = hasDurableHandoff(db, sessionId, generationId);
  const control = db.prepare('SELECT sealed FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?')
    .get(sessionId, generationId) as { sealed: number } | undefined;
  const sealed = control?.sealed === 1;

  if (options.requireLatest !== false) {
    const latestId = getLatestGenerationId(db, sessionId);
    if (latestId !== generationId) {
      return { ok: false, code: 'STALE_EXPECTED_GENERATION', handedOff, sealed, cleanInterrupted: false };
    }
  }
  if (!row.origin_kind || !['interactive', 'continuation'].includes(row.origin_kind)) {
    return { ok: false, code: 'NON_INTERACTIVE_ORIGIN', handedOff, sealed, cleanInterrupted: false };
  }
  if (row.stop_intent !== 'none') {
    return { ok: false, code: 'USER_CANCELLED', handedOff, sealed, cleanInterrupted: false };
  }
  if (row.business_outcome === 'completed') {
    return { ok: false, code: 'ALREADY_COMPLETED', handedOff, sealed, cleanInterrupted: false };
  }
  if (row.business_outcome === 'failed') {
    return { ok: false, code: 'PARENT_FAILED', handedOff, sealed, cleanInterrupted: false };
  }
  if (hasPendingPermissionRequest(db, sessionId)) {
    return { ok: false, code: 'PENDING_PERMISSION', handedOff, sealed, cleanInterrupted: false };
  }
  if (getPendingQuestions(sessionId).length > 0) {
    return { ok: false, code: 'PENDING_QUESTIONS', handedOff, sealed, cleanInterrupted: false };
  }
  const durablePendingSteer = db.prepare(`SELECT 1 FROM session_pending_steers
    WHERE session_id=? AND state='pending' LIMIT 1`).get(sessionId);
  if (Number(row.pending_steer ?? 0) > 0 || durablePendingSteer) {
    return { ok: false, code: 'PENDING_STEER', handedOff, sealed, cleanInterrupted: false };
  }

  // 1. No active producer or unexpired SDK root lease.
  if (db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? AND ended=0 LIMIT 1')
    .get(sessionId, generationId)) {
    return { ok: false, code: 'ACTIVE_PRODUCER', handedOff, sealed, cleanInterrupted: false };
  }
  if (db.prepare(`SELECT 1 FROM sdk_session_bindings b JOIN sdk_root_leases l ON l.root_session_id=b.root_session_id
    WHERE b.app_session_id=? AND l.expires_at_ms>? LIMIT 1`).get(sessionId, now)) {
    return { ok: false, code: 'ACTIVE_ROOT_LEASE', handedOff, sealed, cleanInterrupted: false };
  }

  // 2. Must be durably sealed.
  if (!sealed) {
    return { ok: false, code: 'PARENT_UNSEALED', handedOff, sealed, cleanInterrupted: false };
  }

  // 3. No unresolved tail write (`prepared` or missing `commit_seq`).
  const pendingTail = db.prepare(`SELECT 1 FROM sdk_operation_journal j
    LEFT JOIN sdk_operation_receipts r ON r.session_id=j.session_id AND r.operation_id=j.operation_id
    WHERE j.app_session_id=? AND j.generation_id=?
      AND (j.state='prepared' OR r.commit_seq IS NULL) LIMIT 1`)
    .get(sessionId, generationId);
  if (pendingTail) {
    return { ok: false, code: 'TAIL_WRITE_UNRESOLVED', handedOff, sealed, cleanInterrupted: false };
  }

  // Branch receipt proof on `hasDurableHandoff` (generation.ts:250-255 vs 304-305).
  const ops = db.prepare(`SELECT j.operation_id, j.session_id, j.fingerprint, j.prepared_json, j.state AS journal_state
    FROM sdk_generation_operations g
    JOIN sdk_operation_journal j ON j.operation_id=g.operation_id AND j.session_id=g.session_id
    WHERE g.app_session_id=? AND g.generation_id=?`)
    .all(sessionId, generationId) as Array<{
      operation_id: string;
      session_id: string;
      fingerprint: string;
      prepared_json: string | null;
      journal_state: string;
    }>;
  const opCount = db.prepare('SELECT count(*) FROM sdk_generation_operations WHERE app_session_id=? AND generation_id=?')
    .pluck().get(sessionId, generationId) as number;
  if (opCount !== ops.length) {
    return { ok: false, code: 'GENERATION_JOURNAL_MISSING', handedOff, sealed, cleanInterrupted: false };
  }
  for (const op of ops) {
    // Calibration #292: `committed` MUST come from `lookupReceipt` return status.
    const receiptResult = lookupReceipt(db, op.session_id, op.operation_id);
    if (receiptResult.status !== 'committed' || receiptResult.receipt.fingerprint !== op.fingerprint) {
      return { ok: false, code: 'RECEIPT_MISSING_OR_MISMATCHED', handedOff, sealed, cleanInterrupted: false };
    }
    if (!handedOff && op.journal_state !== 'handed-off' && !op.prepared_json) {
      return { ok: false, code: 'PREPARED_PAYLOAD_MISSING', handedOff, sealed, cleanInterrupted: false };
    }
  }
  if (handedOff && opCount > 0) {
    // Post-handoff: `prepared_json` is cleared; verify durable records exist.
    const recordCount = db.prepare('SELECT count(*) FROM sdk_generation_records WHERE app_session_id=? AND generation_id=?')
      .pluck().get(sessionId, generationId) as number;
    if (recordCount === 0) {
      return { ok: false, code: 'HANDOFF_RECORDS_MISSING', handedOff, sealed, cleanInterrupted: false };
    }
  }

  // 4. Transcript + positive interruption check (explicitly excludes `running`).
  const transcript = inspectGenerationTranscript(db, { appSessionId: sessionId, generationId });
  if (transcript.hasFinalAnswer) {
    return { ok: false, code: 'ALREADY_COMPLETED', handedOff, sealed, cleanInterrupted: false };
  }
  if (transcript.blockingToolCode || transcript.hasFailureEvidence) {
    return { ok: false, code: 'UNSAFE_TRANSCRIPT', reason: transcript.blockingToolCode, handedOff, sealed, cleanInterrupted: false };
  }
  const cleanInterrupted = isCleanInterruptedManualResume(db, sessionId, generationId);
  if (row.business_outcome === 'running') {
    return { ok: false, code: 'STILL_RUNNING', handedOff, sealed, cleanInterrupted };
  }
  if (row.business_outcome !== 'interrupted' && !cleanInterrupted) {
    return { ok: false, code: 'NOT_INTERRUPTED', handedOff, sealed, cleanInterrupted };
  }

  // 5. Original user input receipt (`user` role verified via `resolveOwnerPromptProof`) & branch identity.
  const owner = resolveOwnerPromptProof(db, sessionId, generationId);
  if (!owner) {
    return { ok: false, code: 'ORIGINAL_INPUT_RECEIPT_MISSING', handedOff, sealed, cleanInterrupted };
  }
  if (!isGenerationBranchStillCurrent(db, sessionId, generationId)) {
    return { ok: false, code: 'BRANCH_CHANGED', handedOff, sealed, cleanInterrupted };
  }
  const lastUserRecordId = readLastEffectiveUserInstructionRecordId(db, sessionId);
  if (lastUserRecordId !== owner.recordId) {
    return { ok: false, code: 'NEWER_USER_INSTRUCTION', handedOff, sealed, cleanInterrupted };
  }

  return { ok: true, code: null, handedOff, sealed, cleanInterrupted };
}
