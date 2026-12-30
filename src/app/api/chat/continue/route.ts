import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import {
  ContinueClaimStore,
  ContinueClaimError,
  getDb,
  StreamGenerationStore,
  getSession,
  renewSessionLock,
  releaseSessionLock,
  setSessionRuntimeStatus,
  hasPendingPermissionRequest,
  type ContinueClaimRow,
  type DispatchClaimResult,
} from '@/lib/db';
import { acquireSessionLock } from '@/lib/db/locks';
import { currentContinueClaimOwner, isRuntimeOwnerDead } from '@/lib/db/runtime-owner';
import { readSessionOrigin } from '@/lib/session-store/origins';
import { finalizeGeneration, verifyGenerationHandoff, inspectGenerationTranscript } from '@/lib/session-store/generation';
import {
  hasDurableHandoff,
  readEffectiveContextMessages,
  readGenerationRow,
  resolveBoundContinuationConfig,
  resolveOwnerPromptProof,
  validateParentEligibility,
  isCleanInterruptedManualResume,
  getLatestGenerationId,
  type ContinueGenerationRow,
} from '@/lib/continuation-guards';
import { assertToolResultProjectionSafe, canInstallToolResultProjection } from '@/lib/agent-client/tool-result-projection';
import { streamChat } from '@/lib/agent-client';
import { computeCurrentSkillsDigest } from '@/lib/agent-client/skill-binding-digest';
import { resolveAgentRuntimeSnapshot } from '@/lib/agent-runtime-snapshot';
import { getStreamRegistry } from '@/lib/stream-registry';
import { getPendingQuestions } from '@/lib/question-registry';
import { collectStreamResponse } from '../_stream-collector';
import { createRuntimeCallbacks } from '../_runtime-callbacks';
import type { AgentRuntimeEvent } from '@/types';
import { isShutdownBlocked } from '@/lib/shutdown-gate';
import { reopenAutoClaimForManualCAS } from '@/lib/auto-resume-internal';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CONTINUABLE_ORIGINS = new Set(['interactive', 'continuation']);
function jsonError(status: number, code: string, error: string, details?: Record<string, unknown>) {
  return NextResponse.json({ error, code, ...details }, { status });
}

function pendingBlockCode(db: ReturnType<typeof getDb>, sessionId: string): string | null {
  if (hasPendingPermissionRequest(db, sessionId)) return 'PENDING_PERMISSION';
  if (getPendingQuestions(sessionId).length > 0) return 'PENDING_QUESTIONS';
  return null;
}

function hasGenerationErrorEvent(db: ReturnType<typeof getDb>, sessionId: string, generationId: string): boolean {
  // Only the exact generic restart-reconciliation marker is non-failure.
  // `truncated: {"errorCode":"chat.error.responseInterrupted"}` is real
  // truncation evidence and must never be filtered out.
  const restartMarker = JSON.stringify({ errorCode: 'chat.error.responseInterrupted' });
  return !!db.prepare(`SELECT 1 FROM session_runtime_events
    WHERE app_session_id=? AND generation_id=? AND kind='error'
      AND content != ? LIMIT 1`).get(sessionId, generationId, restartMarker);
}

function hasLiveChildHolder(db: ReturnType<typeof getDb>, sessionId: string, childId: string): boolean {
  const child = readGenerationRow(db, sessionId, childId) as
    { interrupted_at?: number | null; holder_lock_id?: string | null } | undefined;
  if (!child || child.interrupted_at !== null && child.interrupted_at !== undefined) return false;
  if (getStreamRegistry().getActiveGenerationId(sessionId) === childId) return true;
  // Historical ended=0 producer rows and another turn B's session lock are not
  // evidence that C is alive. Require an unexpired session lock explicitly
  // recorded as C's holder lease (renewed by C's process while it runs).
  const lockId = child.holder_lock_id ?? db.prepare(
    'SELECT holder_lock_id FROM stream_generations WHERE session_id=? AND generation_id=?',
  ).pluck().get(sessionId, childId) as string | null | undefined;
  if (!lockId) return false;
  const nowUtc = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const lock = db.prepare('SELECT owner FROM session_runtime_locks WHERE session_id=? AND lock_id=? AND expires_at>? LIMIT 1')
    .get(sessionId, lockId, nowUtc) as { owner: string } | undefined;
  if (!lock) return false;
  return !isRuntimeOwnerDead(lock.owner);
}

function canMutateDispatchedChild(
  db: ReturnType<typeof getDb>,
  sessionId: string,
  claim: ContinueClaimRow,
  child: { holder_lock_id?: string | null } | undefined,
  callerLockId?: string,
): boolean {
  const holderLockId = child?.holder_lock_id ?? null;
  if (!holderLockId) return true; // legacy/manual rows created before atomic holder identity
  if (callerLockId && callerLockId === holderLockId) return true;
  // Dispatch records the process that actually won the CAS; the original
  // claimant may already be a different process. Fall back to owner only for
  // legacy dispatched rows written before dispatcher existed.
  const authority = claim.dispatcher ?? claim.owner;
  if (authority && isRuntimeOwnerDead(authority)) return true;
  if (!authority) return false;
  const nowUtc = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const lockActive = !!db.prepare('SELECT 1 FROM session_runtime_locks WHERE session_id=? AND lock_id=? AND expires_at>? LIMIT 1')
    .get(sessionId, holderLockId, nowUtc);
  // Same actual dispatcher process may reconcile its own child after the old
  // holder lock is gone; another live process never gains rights merely
  // because that lock expired.
  return !lockActive && !!callerLockId && authority === currentContinueClaimOwner();
}

function blockedClaimResponse(
  db: ReturnType<typeof getDb>,
  sessionId: string,
  claim: ContinueClaimRow,
  blockCode: string,
): NextResponse {
  const child = claim.child_generation_id
    ? readGenerationRow(db, sessionId, claim.child_generation_id)
    : undefined;
  const waitingApproval = blockCode === 'PENDING_PERMISSION';
  return NextResponse.json({
    sessionId,
    parentGenerationId: claim.parent_generation_id,
    generationId: claim.child_generation_id,
    childGenerationId: claim.child_generation_id,
    ownerPromptId: claim.owner_prompt_id,
    reason: waitingApproval ? 'waiting_approval' : 'blocked',
    chainId: claim.chain_id,
    error: waitingApproval
      ? 'Permission request is pending; continuation claim is waiting for approval'
      : 'Continuation could not be dispatched',
    code: blockCode,
    started: false,
    inProgress: true,
    handedOff: false,
    pendingApproval: waitingApproval,
    waitingForApproval: waitingApproval,
    claimStatus: claim.status,
    childState: child?.state ?? null,
    childBusinessOutcome: child?.business_outcome ?? null,
    manualVerificationRequired: true,
    claim: {
      status: claim.status,
      dispatchAttempts: claim.dispatch_attempts,
      updatedAt: claim.updated_at,
      rejectReason: claim.reject_reason,
    },
  }, { status: 409 });
}

function tryFinalizeDurableGeneration(
  db: ReturnType<typeof getDb>,
  sessionId: string,
  generationId: string,
  options: { allowTerminalFromRunningProof?: boolean } = {},
): { finalized: boolean; row: ContinueGenerationRow | undefined; verify: ReturnType<typeof verifyGenerationHandoff> } {
  const missing = { ready: false, hasAssistantAnswer: false, hasFinalAnswer: false, hasFailureEvidence: false, hasInterruptionEvidence: false };
  const row = readGenerationRow(db, sessionId, generationId);
  if (!row) return { finalized: false, row, verify: { ...missing, reason: 'generation missing' } };
  if (hasDurableHandoff(db, sessionId, generationId)) {
    return { finalized: true, row, verify: verifyGenerationHandoff(db, { appSessionId: sessionId, generationId }) };
  }
  const verify = verifyGenerationHandoff(db, { appSessionId: sessionId, generationId });
  if (!verify.ready) return { finalized: false, row, verify };
  if (lacksCompletionEvidence(inspectGenerationTranscript(db, { appSessionId: sessionId, generationId }))) {
    return { finalized: false, row, verify };
  }
  const hasError = hasGenerationErrorEvent(db, sessionId, generationId) || verify.hasFailureEvidence;
  if (row.stop_intent === 'user_cancel' && !row.commit_token) {
    if (row.terminal_seq === null) return { finalized: false, row, verify };
  }
  if (row.terminal_seq === null) {
    if (!options.allowTerminalFromRunningProof) return { finalized: false, row, verify };
    if (!verify.hasAssistantAnswer || hasError || verify.hasInterruptionEvidence || verify.blockingToolCode || row.stop_intent !== 'none') {
      return { finalized: false, row, verify };
    }
    if (row.interrupted_at !== null) {
      db.prepare('UPDATE stream_generations SET interrupted_at=NULL WHERE session_id=? AND generation_id=?')
        .run(sessionId, generationId);
    }
    try {
      new StreamGenerationStore(db).markGenerationTerminal(sessionId, generationId, 0);
    } catch {
      return { finalized: false, row: readGenerationRow(db, sessionId, generationId), verify };
    }
  }
  try {
    const latest = readGenerationRow(db, sessionId, generationId);
    if (!latest || latest.terminal_seq === null) return { finalized: false, row: latest, verify };
    if (latest.interrupted_at !== null && latest.stop_intent === 'none'
      && latest.business_outcome !== 'failed' && verify.ready && verify.hasAssistantAnswer
      && !hasError && !verify.hasInterruptionEvidence) {
      db.prepare('UPDATE stream_generations SET interrupted_at=NULL WHERE session_id=? AND generation_id=?')
        .run(sessionId, generationId);
    }
    const failed = latest.business_outcome === 'failed' || hasError;
    const requested = failed ? 'failed'
      : (latest.stop_intent === 'user_cancel' || verify.hasInterruptionEvidence) ? 'interrupted' : undefined;
    finalizeGeneration(db, { appSessionId: sessionId, generationId }, undefined, requested);
  } catch {
    return { finalized: false, row: readGenerationRow(db, sessionId, generationId), verify };
  }
  const latest = readGenerationRow(db, sessionId, generationId);
  return { finalized: hasDurableHandoff(db, sessionId, generationId), row: latest, verify };
}

function hasStartedChildEvidence(db: ReturnType<typeof getDb>, sessionId: string, generationId: string): boolean {
  if (db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? LIMIT 1').get(sessionId, generationId)) return true;
  if (db.prepare('SELECT 1 FROM sdk_generation_operations WHERE app_session_id=? AND generation_id=? LIMIT 1').get(sessionId, generationId)) return true;
  return false;
}

function lacksCompletionEvidence(transcript: {
  hasEndEvidence: boolean;
  hasAssistantText: boolean;
}): boolean {
  // Assistant text without durable normal-end proof is an ambiguous partial
  // answer. Committed tool results without trailing assistant text remain
  // safely continuable via the normal eligibility checks.
  return !transcript.hasEndEvidence && transcript.hasAssistantText;
}

function existingClaimResponse(
  db: ReturnType<typeof getDb>,
  sessionId: string,
  initialClaim: ContinueClaimRow,
  options: { allowFinalize?: boolean; callerLockId?: string; claimRecheckDepth?: number } = {},
): { response: NextResponse; claim: ContinueClaimRow } {
  let allowFinalize = options.allowFinalize !== false;
  let claim = initialClaim;
  const recheckLatest = (latest: ContinueClaimRow, nextAllowFinalize: boolean) => {
    const depth = options.claimRecheckDepth ?? 0;
    if (depth >= 4) {
      return {
        response: NextResponse.json({
          error: 'Continuation claim changed concurrently; retry to observe the current state',
          code: 'CONTINUE_CLAIM_CONTENDED',
          started: false,
          inProgress: false,
          handedOff: false,
          manualVerificationRequired: true,
        }, { status: 409 }),
        claim: latest,
      };
    }
    return existingClaimResponse(db, sessionId, latest, {
      allowFinalize: nextAllowFinalize,
      callerLockId: options.callerLockId,
      claimRecheckDepth: depth + 1,
    });
  };
  const base = () => ({
    sessionId,
    parentGenerationId: claim.parent_generation_id,
    generationId: claim.child_generation_id,
    childGenerationId: claim.child_generation_id,
    ownerPromptId: claim.owner_prompt_id,
    reason: 'manual',
    chainId: claim.chain_id,
    claim: {
      status: claim.status,
      dispatchAttempts: claim.dispatch_attempts,
      updatedAt: claim.updated_at,
      rejectReason: claim.reject_reason,
    },
  });
  let readOnlySnapshot = false;
  let readOnlyChild: ContinueGenerationRow | undefined;
  if (!allowFinalize) {
    // Read claim + child in one SQLite snapshot so a live holder's concurrent
    // dispatch/completion can never mix a stale claim with a newer child state.
    const snapshot = db.transaction(() => {
      const latest = new ContinueClaimStore(db).getClaim(sessionId, claim.parent_generation_id);
      const latestChild = latest?.child_generation_id
        ? readGenerationRow(db, sessionId, latest.child_generation_id)
        : undefined;
      return { latest, latestChild };
    })();
    if (snapshot.latest && (
      snapshot.latest.status !== claim.status
      || snapshot.latest.dispatch_attempts !== claim.dispatch_attempts
      || snapshot.latest.updated_at !== claim.updated_at
      || snapshot.latest.child_generation_id !== claim.child_generation_id
      || (snapshot.latest.owner ?? null) !== (claim.owner ?? null)
    )) {
      return recheckLatest(snapshot.latest, false);
    }
    if (snapshot.latest) claim = snapshot.latest;
    readOnlyChild = snapshot.latestChild;
    readOnlySnapshot = true;
  }
  if (claim.status === 'claimed') {
    const child = readOnlySnapshot
      ? readOnlyChild
      : (claim.child_generation_id ? readGenerationRow(db, sessionId, claim.child_generation_id) : undefined);
    const store = new ContinueClaimStore(db);
    const rejectSnapshot = (reason: string) => {
      const snapshot = claim;
      return store.rejectClaimIfCurrent(
        sessionId,
        snapshot.parent_generation_id,
        { owner: snapshot.owner ?? null, childGenerationId: snapshot.child_generation_id ?? null },
        reason,
      );
    };
    if (child?.interrupted_at !== null && child?.interrupted_at !== undefined) {
      const rejected = rejectSnapshot('child_interrupted');
      if (!rejected.rejected) {
        const latest = rejected.claim ?? store.getClaim(sessionId, claim.parent_generation_id);
        if (!latest) return { response: jsonError(404, 'PARENT_NOT_FOUND', 'Expected generation not found'), claim };
        return recheckLatest(latest, allowFinalize);
      }
      claim = rejected.claim ?? claim;
      return {
        response: NextResponse.json({
          ...base(),
          error: 'Continuation child was interrupted on restart before it started; no auto-resume',
          code: 'CONTINUE_CHILD_INTERRUPTED_BEFORE_START',
          started: false,
          handedOff: false,
          manualVerificationRequired: true,
        }, { status: 409 }),
        claim,
      };
    }
    if (claim.owner && isRuntimeOwnerDead(claim.owner)) {
      const rejected = rejectSnapshot('child_interrupted');
      const latest = rejected.claim ?? store.getClaim(sessionId, claim.parent_generation_id);
      if (!latest) return { response: jsonError(404, 'PARENT_NOT_FOUND', 'Expected generation not found'), claim };
      if (!rejected.rejected) return recheckLatest(latest, allowFinalize);
      claim = latest;
      return existingClaimResponse(db, sessionId, claim, {
        allowFinalize,
        callerLockId: options.callerLockId,
        claimRecheckDepth: (options.claimRecheckDepth ?? 0) + 1,
      });
    }
    if (!allowFinalize) {
      const waitingChild = child;
      return {
        response: NextResponse.json({
          ...base(),
          started: false,
          inProgress: true,
          childState: waitingChild?.state ?? null,
          childBusinessOutcome: waitingChild?.business_outcome ?? null,
        }, { status: 200 }),
        claim,
      };
    }
    const parent = readGenerationRow(db, sessionId, claim.parent_generation_id);
    const cleanInterruptedParent = !!parent
      && isCleanInterruptedManualResume(db, sessionId, parent.generation_id);
    if (parent && (parent.stop_intent === 'user_cancel'
      || parent.business_outcome === 'failed'
      || (!cleanInterruptedParent && (parent.terminal_seq !== null
        || parent.business_outcome === 'completed'
        || hasDurableHandoff(db, sessionId, parent.generation_id))))) {
      const reason = parent.stop_intent === 'user_cancel' ? 'user_cancel'
        : parent.business_outcome === 'failed' ? 'parent_failed'
          : 'parent_completed';
      const rejected = rejectSnapshot(reason);
      if (!rejected.rejected) {
        const latest = rejected.claim ?? store.getClaim(sessionId, claim.parent_generation_id);
        if (!latest) return { response: jsonError(404, 'PARENT_NOT_FOUND', 'Expected generation not found'), claim };
        return recheckLatest(latest, allowFinalize);
      }
      claim = rejected.claim ?? claim;
      const code = reason === 'user_cancel' ? 'CONTINUE_REVOKED_BY_STOP'
        : reason === 'parent_failed' ? 'PARENT_FAILED_MANUAL_REQUIRED' : 'ALREADY_COMPLETED';
      return {
        response: NextResponse.json({
          ...base(),
          error: 'Parent state changed after the claim was prepared; no dispatch occurred',
          code,
          started: false,
          handedOff: false,
          manualVerificationRequired: true,
        }, { status: 409 }),
        claim,
      };
    }
    const waitingBlock = pendingBlockCode(db, sessionId);
    if (waitingBlock) {
      return { response: blockedClaimResponse(db, sessionId, claim, waitingBlock), claim };
    }
    return {
      response: NextResponse.json({ ...base(), started: false, inProgress: true }, { status: 200 }),
      claim,
    };
  }
  if (claim.status === 'dispatched') {
    let child = readOnlySnapshot
      ? readOnlyChild
      : (claim.child_generation_id ? readGenerationRow(db, sessionId, claim.child_generation_id) : undefined);
    if (!allowFinalize) {
      const verifyNow = claim.child_generation_id
        ? verifyGenerationHandoff(db, { appSessionId: sessionId, generationId: claim.child_generation_id })
        : undefined;
      const sealedReady = !!verifyNow?.ready && !lacksCompletionEvidence(inspectGenerationTranscript(db, {
        appSessionId: sessionId, generationId: claim.child_generation_id!,
      }));
      const liveHolder = !!claim.child_generation_id
        && hasLiveChildHolder(db, sessionId, claim.child_generation_id);
      if (!sealedReady && !liveHolder) {
        const canMutate = !!claim.child_generation_id
          && canMutateDispatchedChild(db, sessionId, claim, child, options.callerLockId);
        if (!canMutate) {
          return {
            response: NextResponse.json({
              ...base(),
              error: 'Continuation child holder cannot be verified; refusing to rewrite active child',
              code: 'CONTINUE_CHILD_HOLDER_UNVERIFIED_MANUAL_REQUIRED',
              started: false,
              inProgress: false,
              handedOff: false,
              childState: child?.state ?? null,
              childBusinessOutcome: child?.business_outcome ?? null,
              retryable: true,
              manualVerificationRequired: true,
            }, { status: 409 }),
            claim,
          };
        }
        // Caller either holds the exact recorded lock or the actual dispatcher
        // is provably dead; only then may read-only retry paths settle C.
        allowFinalize = true;
      }
    }
    if (!allowFinalize) {
      const retryVerify = claim.child_generation_id
        ? verifyGenerationHandoff(db, { appSessionId: sessionId, generationId: claim.child_generation_id })
        : null;
      const retryInterrupted = !!retryVerify?.ready && (
        !!child?.interrupted_at
        || (!!child?.stop_intent && child.stop_intent !== 'none')
        || !!retryVerify?.hasInterruptionEvidence
        || lacksCompletionEvidence(inspectGenerationTranscript(db, {
          appSessionId: sessionId, generationId: claim.child_generation_id!,
        }))
      );
      if (claim.child_generation_id && child && retryVerify
        && retryInterrupted
        && !hasLiveChildHolder(db, sessionId, claim.child_generation_id)) {
        // Sealed interrupted C awaiting durable handoff, with no live holder:
        // return an explicit manual/handoff state, never inProgress:true.
        return {
          response: NextResponse.json({
            ...base(),
            error: 'Continuation child is sealed and awaiting durable handoff; manual verification required',
            code: 'CONTINUE_CHILD_HANDOFF_PENDING',
            started: false,
            inProgress: false,
            handedOff: false,
            childState: child.state,
            childBusinessOutcome: child.business_outcome ?? null,
            childCommitToken: child.commit_token ?? null,
            retryable: false,
            manualVerificationRequired: true,
          }, { status: 409 }),
          claim,
        };
      }
      return {
        response: NextResponse.json({
          ...base(),
          started: false,
          inProgress: true,
          handedOff: false,
          childState: child?.state ?? null,
          childBusinessOutcome: child?.business_outcome ?? null,
          pendingDrain: !!child && child.terminal_seq !== null,
        }, { status: 200 }),
        claim,
      };
    }
    if (!claim.child_generation_id || !child) {
      return {
        response: NextResponse.json({
          ...base(), error: 'Continuation child is missing', code: 'CONTINUE_CHILD_MISSING',
          started: false, handedOff: false, status: 'failed', manualVerificationRequired: true,
        }, { status: 409 }),
        claim,
      };
    }
    const childId = claim.child_generation_id;
    if (!canMutateDispatchedChild(db, sessionId, claim, child, options.callerLockId)) {
      return {
        response: NextResponse.json({
          ...base(),
          error: 'Continuation child holder cannot be verified; refusing to rewrite active child',
          code: 'CONTINUE_CHILD_HOLDER_UNVERIFIED_MANUAL_REQUIRED',
          started: false,
          inProgress: false,
          handedOff: false,
          childState: child.state,
          childBusinessOutcome: child.business_outcome ?? null,
          retryable: true,
          manualVerificationRequired: true,
        }, { status: 409 }),
        claim,
      };
    }
    const verify = verifyGenerationHandoff(db, { appSessionId: sessionId, generationId: childId });
    const canReconcile = child.terminal_seq !== null || child.commit_token !== null || verify.ready;
    let finalized = false;
    if (canReconcile) {
      const result = tryFinalizeDurableGeneration(db, sessionId, childId, {
        allowTerminalFromRunningProof: true,
      });
      finalized = result.finalized;
      child = result.row ?? child;
      if (finalized) {
        const childFailed = child?.business_outcome === 'failed' || hasGenerationErrorEvent(db, sessionId, childId);
        const childIncomplete = child?.business_outcome === 'interrupted';
        new ContinueClaimStore(db).setClaimStatus(
          sessionId,
          claim.parent_generation_id,
          childFailed || childIncomplete ? 'rejected' : 'completed',
          childFailed ? 'parent_failed' : childIncomplete ? 'child_incomplete' : undefined,
        );
        claim = new ContinueClaimStore(db).getClaim(sessionId, claim.parent_generation_id) ?? claim;
      }
    }
    if (!finalized && lacksCompletionEvidence(inspectGenerationTranscript(db, { appSessionId: sessionId, generationId: childId }))) {
      return {
        response: NextResponse.json({
          ...base(),
          error: 'Continuation child ended without normal-end evidence and produced partial output; manual verification required',
          code: 'PARENT_INCOMPLETE_MANUAL_REQUIRED',
          started: false,
          inProgress: false,
          handedOff: false,
          childState: child?.state ?? null,
          childBusinessOutcome: child?.business_outcome ?? null,
          manualVerificationRequired: true,
        }, { status: 409 }),
        claim,
      };
    }
    if (finalized) {
      if (child?.business_outcome === 'failed' || hasGenerationErrorEvent(db, sessionId, childId)) {
        return {
          response: NextResponse.json({
            ...base(),
            error: 'Continuation child failed; manual verification required',
            code: 'PARENT_FAILED_MANUAL_REQUIRED',
            started: false,
            inProgress: false,
            handedOff: true,
            childState: child?.state ?? null,
            childBusinessOutcome: child?.business_outcome ?? null,
            childCommitToken: child?.commit_token ?? null,
            manualVerificationRequired: true,
          }, { status: 409 }),
          claim,
        };
      }
      if (child?.business_outcome === 'interrupted' && child?.stop_intent !== 'user_cancel') {
        return {
          response: NextResponse.json({
            ...base(),
            error: 'Continuation child ended without a real final assistant answer; manual verification required',
            code: 'PARENT_INCOMPLETE_MANUAL_REQUIRED',
            started: false,
            inProgress: false,
            handedOff: true,
            childState: child?.state ?? null,
            childBusinessOutcome: child?.business_outcome ?? null,
            childCommitToken: child?.commit_token ?? null,
            manualVerificationRequired: true,
          }, { status: 409 }),
          claim,
        };
      }
      return {
        response: NextResponse.json({
          ...base(),
          started: false,
          inProgress: false,
          handedOff: true,
          childState: child?.state ?? null,
          childBusinessOutcome: child?.business_outcome ?? null,
          childCommitToken: child?.commit_token ?? null,
        }, { status: 200 }),
        claim,
      };
    }
    const hasStartedEvidence = hasStartedChildEvidence(db, sessionId, childId);
    if (canReconcile || !hasStartedEvidence) {
      if (!canReconcile && !hasStartedEvidence) {
        // Close the never-started child synchronously so inventory no longer
        // reports it as active while preserving the deterministic manual error.
        new ContinueClaimStore(db).finalizeUnstartedChild(sessionId, claim.parent_generation_id, 'never_started');
        child = readGenerationRow(db, sessionId, childId) ?? child;
      }
      return {
        response: NextResponse.json({
          ...base(),
          error: canReconcile
            ? 'Continuation child ended without recoverable handoff proof; manual verification required'
            : 'Continuation child was never started after claim dispatch; manual verification required',
          code: canReconcile ? 'CONTINUE_CHILD_HANDOFF_PENDING' : 'CONTINUE_CHILD_NOT_STARTED_MANUAL_REQUIRED',
          started: false,
          inProgress: false,
          handedOff: false,
          childState: child.state,
          childBusinessOutcome: child.business_outcome ?? null,
          childCommitToken: child.commit_token ?? null,
          reason: verify.reason ?? (canReconcile ? 'handoff not durable' : 'no producer or journal evidence'),
          retryable: false,
          manualVerificationRequired: true,
        }, { status: 409 }),
        claim,
      };
    }
    if (!hasLiveChildHolder(db, sessionId, childId)) {
      // Historical producer/journal rows are not proof of a live holder. An
      // unsealed child with no active holder must block explicitly for manual
      // verification, never report permanent inProgress.
      return {
        response: NextResponse.json({
          ...base(),
          error: 'Continuation child is unsealed and has no active holder; manual verification required',
          code: 'CONTINUE_CHILD_UNSEALED_MANUAL_REQUIRED',
          started: false,
          inProgress: false,
          handedOff: false,
          childState: child.state,
          childBusinessOutcome: child.business_outcome ?? null,
          reason: verify.reason ?? 'no active holder and handoff not sealable',
          retryable: false,
          manualVerificationRequired: true,
        }, { status: 409 }),
        claim,
      };
    }
    // Child has a live holder/lease; retry remains a dedup/in-progress response.
    return {
      response: NextResponse.json({
        ...base(),
        started: false,
        inProgress: true,
        handedOff: false,
        childState: child.state,
        childBusinessOutcome: child.business_outcome ?? null,
        pendingDrain: child.terminal_seq !== null,
      }, { status: 200 }),
      claim,
    };
  }
  if (claim.status === 'completed') {
    let child = claim.child_generation_id
      ? readGenerationRow(db, sessionId, claim.child_generation_id)
      : undefined;
    let handedOff = !!claim.child_generation_id && !!child
      && hasDurableHandoff(db, sessionId, claim.child_generation_id);
    if (claim.child_generation_id && child && !handedOff && allowFinalize) {
      const result = tryFinalizeDurableGeneration(db, sessionId, claim.child_generation_id, {
        allowTerminalFromRunningProof: true,
      });
      handedOff = result.finalized;
      child = result.row ?? child;
    }
    if (handedOff && claim.child_generation_id
      && (child?.business_outcome === 'failed' || hasGenerationErrorEvent(db, sessionId, claim.child_generation_id))) {
      return {
        response: NextResponse.json({
          ...base(),
          error: 'Continuation child failed; manual verification required',
          code: 'PARENT_FAILED_MANUAL_REQUIRED',
          started: false,
          inProgress: false,
          handedOff: true,
          childState: child?.state ?? null,
          childBusinessOutcome: child?.business_outcome ?? null,
          childCommitToken: child?.commit_token ?? null,
          manualVerificationRequired: true,
        }, { status: 409 }),
        claim,
      };
    }
    if (handedOff && claim.child_generation_id
      && child?.business_outcome === 'interrupted' && child?.stop_intent !== 'user_cancel') {
      return {
        response: NextResponse.json({
          ...base(),
          error: 'Continuation child ended without a real final assistant answer; manual verification required',
          code: 'PARENT_INCOMPLETE_MANUAL_REQUIRED',
          started: false,
          inProgress: false,
          handedOff: true,
          childState: child?.state ?? null,
          childBusinessOutcome: child?.business_outcome ?? null,
          childCommitToken: child?.commit_token ?? null,
          manualVerificationRequired: true,
        }, { status: 409 }),
        claim,
      };
    }
    if (!handedOff && allowFinalize && claim.child_generation_id && child
      && (child.terminal_seq !== null || child.commit_token !== null || !hasStartedChildEvidence(db, sessionId, claim.child_generation_id))) {
      return {
        response: NextResponse.json({
          ...base(),
          error: child.terminal_seq !== null
            ? 'Continuation child ended without recoverable handoff proof; manual verification required'
            : 'Continuation child was never started; manual verification required',
          code: child.terminal_seq !== null ? 'CONTINUE_CHILD_HANDOFF_PENDING' : 'CONTINUE_CHILD_NOT_STARTED_MANUAL_REQUIRED',
          started: false,
          inProgress: false,
          handedOff: false,
          childState: child.state,
          childBusinessOutcome: child.business_outcome ?? null,
          childCommitToken: child.commit_token ?? null,
          retryable: false,
          manualVerificationRequired: true,
        }, { status: 409 }),
        claim,
      };
    }
    return {
      response: NextResponse.json({
        ...base(),
        started: false,
        inProgress: !handedOff && !allowFinalize,
        handedOff,
        childState: child?.state ?? null,
        childBusinessOutcome: child?.business_outcome ?? null,
        childCommitToken: child?.commit_token ?? null,
      }, { status: 200 }),
      claim,
    };
  }
  let code = 'CONTINUE_CLAIM_REJECTED';
  let message = 'Continuation claim was revoked';
  if (claim.reject_reason === 'user_cancel') {
    code = 'CONTINUE_REVOKED_BY_STOP';
    message = 'Continuation was revoked by a durable user stop';
  } else if (claim.reject_reason === 'stop_intent_persist_failed') {
    code = 'CONTINUE_STOP_UNRESOLVED';
    message = 'Stop intent was not durably recorded; resolve the stop before retrying';
  } else if (claim.reject_reason === 'child_interrupted') {
    code = 'CONTINUE_CHILD_INTERRUPTED_BEFORE_START';
    message = 'Continuation child was interrupted on restart before it started';
  } else if (claim.reject_reason === 'claim_owner_exited') {
    code = 'CONTINUE_CLAIM_OWNER_EXITED_MANUAL_REQUIRED';
    message = 'The continuation claim holder exited before dispatch; manual verification required';
  } else if (claim.reject_reason === 'child_incomplete') {
    code = 'PARENT_INCOMPLETE_MANUAL_REQUIRED';
    message = 'Continuation child ended without a real final assistant answer; manual verification required';
  } else if (claim.reject_reason === 'pending_permission') {
    code = 'PENDING_PERMISSION';
    message = 'Permission request is pending';
  } else if (claim.reject_reason === 'pending_question') {
    code = 'PENDING_QUESTIONS';
    message = 'Questions are pending';
  } else if (claim.reject_reason === 'stop_requested' || claim.reject_reason === 'continue_stopped_before_start') {
    code = 'CONTINUE_STOPPED_BEFORE_START';
    message = 'Continuation was stopped before dispatch';
  } else if (claim.reject_reason === 'newer_user_instruction_manual_required') {
    code = 'NEWER_USER_INSTRUCTION_MANUAL_REQUIRED';
    message = 'A newer user instruction exists on the current effective branch; continuation refused';
  } else if (claim.reject_reason === 'expired') {
    code = 'CLAIM_EXPIRED';
    message = 'Continuation claim expired';
  } else if (claim.reject_reason === 'parent_completed') {
    code = 'ALREADY_COMPLETED';
    message = 'Parent task already completed';
  } else if (claim.reject_reason === 'parent_failed') {
    code = 'PARENT_FAILED_MANUAL_REQUIRED';
    message = 'Parent generation failed; manual verification required';
  } else if (claim.reject_reason === 'bound_provider_config_changed') {
    code = 'BOUND_PROVIDER_CONFIG_CHANGED';
    message = 'Provider configuration changed after the original turn; continuation refused';
  } else if (claim.reject_reason === 'bound_provider_credential_required') {
    code = 'BOUND_PROVIDER_CREDENTIAL_REQUIRED';
    message = 'Bound provider credentials are not ready; continuation refused';
  } else if (claim.reject_reason === 'bound_model_changed') {
    code = 'BOUND_MODEL_CHANGED';
    message = 'Session model changed after the original turn; continuation refused';
  } else if (claim.reject_reason === 'bound_model_selection_changed') {
    code = 'BOUND_MODEL_SELECTION_CHANGED';
    message = 'Session model selection changed after the original turn; continuation refused';
  } else if (claim.reject_reason === 'bound_model_unavailable') {
    code = 'BOUND_MODEL_UNAVAILABLE';
    message = 'Original model is unavailable; continuation refused';
  } else if (claim.reject_reason === 'bound_provider_unavailable') {
    code = 'BOUND_PROVIDER_UNAVAILABLE';
    message = 'Original provider is unavailable; continuation refused';
  } else if (claim.reject_reason === 'bound_provider_changed') {
    code = 'BOUND_PROVIDER_CHANGED';
    message = 'Session provider changed after the original turn; continuation refused';
  } else if (claim.reject_reason === 'bound_agent_changed') {
    code = 'BOUND_AGENT_CHANGED';
    message = 'Session expert changed after the original turn; continuation refused';
  } else if (claim.reject_reason === 'bound_agent_config_changed') {
    code = 'BOUND_AGENT_CONFIG_CHANGED';
    message = 'Expert configuration changed after the original turn; continuation refused';
  } else if (claim.reject_reason === 'bound_agent_unavailable') {
    code = 'BOUND_AGENT_UNAVAILABLE';
    message = 'Original expert is unavailable; continuation refused';
  } else if (claim.reject_reason === 'bound_cwd_changed') {
    code = 'BOUND_CWD_CHANGED';
    message = 'Working directory changed after the original turn; continuation refused';
  } else if (claim.reject_reason === 'bound_cwd_invalid') {
    code = 'BOUND_CWD_INVALID';
    message = 'Original working directory is invalid; continuation refused';
  } else if (claim.reject_reason === 'parent_branch_changed_manual_required') {
    code = 'PARENT_BRANCH_CHANGED_MANUAL_REQUIRED';
    message = 'The SDK effective branch changed after the original input; continuation refused';
  } else if (claim.reject_reason === 'session_forbidden') {
    code = 'SESSION_FORBIDDEN';
    message = 'Session is archived, deleted or not permitted';
  } else if (claim.reject_reason === 'parent_steer_pending_manual_required') {
    code = 'PARENT_STEER_PENDING_MANUAL_REQUIRED';
    message = 'An accepted steering instruction is still pending delivery or explicit withdrawal; continuation refused';
  }
  return {
    response: NextResponse.json({
      ...base(),
      error: message,
      code,
      started: false,
      inProgress: false,
      handedOff: false,
      status: 'failed',
      manualVerificationRequired: true,
    }, { status: 409 }),
    claim,
  };
}

export async function POST(request: NextRequest) {
  if (isShutdownBlocked()) {
    return jsonError(503, 'SHUTDOWN_IN_PROGRESS', 'Application shutdown is in progress', { started: false, retryable: true });
  }
  let body: {
    sessionId?: string;
    expectedGenerationId?: string;
    source?: string;
    inputVersion?: number;
    taskSeq?: number;
  };
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'INVALID_BODY', 'Invalid JSON body');
  }
  const { sessionId, expectedGenerationId } = body;
  if (!sessionId || typeof sessionId !== 'string') {
    return jsonError(400, 'INVALID_SESSION_ID', 'sessionId is required');
  }
  if (!expectedGenerationId || typeof expectedGenerationId !== 'string') {
    return jsonError(400, 'EXPECTED_GENERATION_REQUIRED', 'expectedGenerationId is required');
  }

  const db = getDb();
  const sessions = db.prepare('SELECT id, title, sdk_session_id, status, provider_id, model, model_selection_id, sdk_cwd, working_directory, workspace_directory, effort, agent_id FROM chat_sessions WHERE id=?')
    .all(sessionId) as Array<Record<string, unknown>>;
  const session = sessions[0] as {
    id: string; title: string | null; sdk_session_id: string | null;
    status: string; provider_id: string | null; model: string | null; model_selection_id: string | null;
    sdk_cwd: string | null; working_directory: string | null; workspace_directory: string | null;
    effort: string | null; agent_id: string | null;
  } | undefined;
  if (!session) return jsonError(404, 'SESSION_NOT_FOUND', 'Session not found', { sessionId });
  if (session.status !== 'active' || readSessionOrigin(db, sessionId)?.deleted) {
    return jsonError(403, 'SESSION_FORBIDDEN', 'Session is archived, deleted or not permitted', { sessionId });
  }

  const claims = new ContinueClaimStore(db);
  const existingBeforeLock = claims.getClaim(sessionId, expectedGenerationId);

  const parentBeforeLock = readGenerationRow(db, sessionId, expectedGenerationId);
  if (!parentBeforeLock) return jsonError(404, 'PARENT_NOT_FOUND', 'Expected generation not found');
  if (claims.hasPendingSteer(sessionId)) {
    return jsonError(409, 'PARENT_STEER_PENDING_MANUAL_REQUIRED',
      'An accepted steering instruction is still pending delivery or explicit withdrawal; manual continuation refused', {
        manualVerificationRequired: true,
      });
  }

  const latestBeforeLock = getLatestGenerationId(db, sessionId);
  if (!existingBeforeLock && latestBeforeLock !== expectedGenerationId) {
    // Another process may have created/handed off the same-parent claim in the
    // tiny window after our first claim read. Re-read before declaring stale.
    const concurrentClaim = claims.getClaim(sessionId, expectedGenerationId);
    if (concurrentClaim) {
      // Read-only here: we have not acquired the session lock yet, so never
      // bypass the original holder's settlement ownership.
      return existingClaimResponse(db, sessionId, concurrentClaim, { allowFinalize: false }).response;
    }
    return jsonError(409, 'STALE_EXPECTED_GENERATION', 'expectedGenerationId is not the latest generation', {
      latestGenerationId: latestBeforeLock ?? null,
    });
  }

  // Legacy guard: non-continuable origins are rejected before lock/claim.
  if (!parentBeforeLock.origin_kind || !CONTINUABLE_ORIGINS.has(parentBeforeLock.origin_kind)) {
    return jsonError(409, 'PARENT_ORIGIN_INELIGIBLE', `Cannot continue ${parentBeforeLock.origin_kind ?? 'legacy'} generation from chat`, {
      parentOrigin: parentBeforeLock.origin_kind ?? null,
    });
  }

  // Register this in-flight continuation preparation durably so an
  // /interrupt accepted while waiting for context or another continuation lock
  // prevents any claim, child start, model call, or tool side effect.
  if (isShutdownBlocked()) {
    return jsonError(503, 'SHUTDOWN_IN_PROGRESS', 'Application shutdown is in progress', { started: false, retryable: true });
  }
  const preparationId = `continue-prep-${randomUUID()}`;
  claims.beginPreparation(sessionId, expectedGenerationId, preparationId);
  const stopPreparationResponse = () => jsonError(
    409,
    'CONTINUE_STOPPED_BEFORE_START',
    'Continuation was stopped before dispatch; no model call or tool execution occurred',
    { started: false, stopped: true, manualVerificationRequired: false, retryable: true },
  );
  let preparationClosed = false;
  const closePreparation = () => {
    if (preparationClosed) return;
    preparationClosed = true;
    try { claims.endPreparation(sessionId, preparationId); } catch { /* best effort */ }
  };
  // Preparation stop only revokes the claim still owned by this exact request
  // (owner + preparation + unexpired + untaken). A stale request resuming
  // after lock expiry must never rewrite a child handed off/completed by
  // another request; it re-reads and returns the current durable state instead.
  const stopPreparedClaimResponse = (callerLockId?: string, includeDispatched = false) => {
    const stopped = claims.rejectClaimForStoppedPreparation(
      sessionId, expectedGenerationId, preparationId, { includeDispatched },
    );
    if (stopped.rejected) return stopPreparationResponse();
    const latest = stopped.claim ?? claims.getClaim(sessionId, expectedGenerationId);
    if (latest && ['claimed', 'dispatched', 'completed'].includes(latest.status)) {
      return existingClaimResponse(db, sessionId, latest, {
        allowFinalize: false,
        callerLockId,
      }).response;
    }
    return stopPreparationResponse();
  };

  try {

  // In-process active stream must not race continuation. A same-parent retry
  if (getStreamRegistry().getSnapshot(sessionId)?.phase === 'active') {
    const activeClaim = existingBeforeLock ?? claims.getClaim(sessionId, expectedGenerationId);
    if (activeClaim && (activeClaim.status === 'claimed' || activeClaim.status === 'dispatched')) {
      const childIsActiveHolder = !!activeClaim.child_generation_id
        && hasLiveChildHolder(db, sessionId, activeClaim.child_generation_id);
      // Only the child itself may be reported as in progress. An unrelated
      // active stream B must not mask C's real rejected/unsealed state.
      return existingClaimResponse(db, sessionId, activeClaim, { allowFinalize: !childIsActiveHolder }).response;
    }
    return jsonError(409, 'SESSION_BUSY', 'Session has an active stream');
  }

  // Acquire normal session lock BEFORE any claim/child insert or active
  // generation update. A busy lock has zero DB side effects.
  const lockId = `continue-${randomUUID()}`;
  // A live continuation accepts steering from the moment it owns the session
  // lock, exactly like /api/chat's validator (lock + running in one transaction).
  const acquireContinueLock = () => db.transaction(() => {
    const ok = acquireSessionLock(sessionId, lockId, 'continue');
    if (ok) setSessionRuntimeStatus(sessionId, 'running');
    return ok;
  })();
  let acquired = acquireContinueLock();
  if (!acquired) {
    // Another continuation may still be preparing claim + child before the
    // lock is released (context building can exceed 2s under full-suite load).
    // Keep waiting while the conflicting lock belongs to a continuation, and
    // return its durable C as soon as the claim appears. Unrelated lock owners
    // still fail fast with zero DB side effects.
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (claims.isPreparationStopped(sessionId, preparationId)) {
        closePreparation();
        return stopPreparationResponse();
      }
      const concurrentClaim = claims.getClaim(sessionId, expectedGenerationId);
      if (concurrentClaim) {
        const resp = existingClaimResponse(db, sessionId, concurrentClaim, { allowFinalize: false }).response;
        closePreparation();
        return resp;
      }
      const lockRow = db.prepare('SELECT lock_id, expires_at FROM session_runtime_locks WHERE session_id=?')
        .get(sessionId) as { lock_id: string; expires_at: string } | undefined;
      const nowUtc = new Date().toISOString().replace('T', ' ').slice(0, 19);
      if (!lockRow || lockRow.expires_at <= nowUtc) {
        // Missing or expired lock: acquireSessionLock also removes expired rows.
        acquired = acquireContinueLock();
        if (acquired) break;
      } else if (!lockRow.lock_id.startsWith('continue-')) {
        break;
      }
      await new Promise<void>(resolve => setTimeout(resolve, 20));
    }
    if (acquired) {
      // Every return/error after re-lock must release the lock unless the
      // subsequent dispatch path explicitly takes ownership of it.
      let keepLock = false;
      try {
        const concurrentClaim = claims.getClaim(sessionId, expectedGenerationId);
        if (concurrentClaim) {
          const resp = existingClaimResponse(db, sessionId, concurrentClaim, { allowFinalize: false, callerLockId: lockId }).response;
          closePreparation();
          return resp;
        }
        keepLock = true;
      } finally {
        if (!keepLock) {
          try {
            const released = releaseSessionLock(sessionId, lockId);
            if (released) setSessionRuntimeStatus(sessionId, 'idle');
          } catch { /* best effort */ }
          acquired = false;
        }
      }
    }
    const finalClaim = acquired ? undefined : claims.getClaim(sessionId, expectedGenerationId);
    if (finalClaim) {
      closePreparation();
      return existingClaimResponse(db, sessionId, finalClaim, { allowFinalize: false }).response;
    }
    if (!acquired) {
      closePreparation();
      return jsonError(409, 'SESSION_BUSY', 'Session is busy processing another request', {
        retryable: true,
        reason: 'continuation preparation still in progress; retry with the original parent generation',
      });
    }
  }

  let lockHeld = true;
  let streamStarted = false;
  const releaseLock = () => {
    if (!lockHeld) return;
    let released = false;
    try { released = releaseSessionLock(sessionId, lockId); } catch { /* best effort */ }
    lockHeld = false;
    if (released && !streamStarted) {
      try { setSessionRuntimeStatus(sessionId, 'idle'); } catch { /* best effort */ }
    }
  };
  const stillHoldsSessionLock = () => {
    try { return renewSessionLock(sessionId, lockId, 300); } catch { return false; }
  };
  const currentClaimReadOnlyResponse = () => {
    const latest = claims.getClaim(sessionId, expectedGenerationId);
    if (latest) {
      return existingClaimResponse(db, sessionId, latest, {
        allowFinalize: false,
        callerLockId: lockId,
      }).response;
    }
    return NextResponse.json({
      sessionId, expectedGenerationId, status: 'claim_lost', started: false,
      inProgress: false, retryable: true,
    }, { status: 409 });
  };

  try {
    if (claims.isPreparationStopped(sessionId, preparationId)) {
      releaseLock();
      return stopPreparationResponse();
    }
    // Build expensive/system prompt context while holding the session lock so
    // claim preparation + dispatch + stream registration remain race-free.
    let finalSystemPrompt = '';
    try {
      const { buildCliToolsContext } = await import('@/lib/cli-tools-context');
      finalSystemPrompt = (await buildCliToolsContext()) ?? '';
    } catch (error) {
      console.warn('[continue] Failed to build CLI tools context:', error);
    }
    if (claims.isPreparationStopped(sessionId, preparationId)) {
      releaseLock();
      return stopPreparationResponse();
    }
    if (!canInstallToolResultProjection()) {
      releaseLock();
      return jsonError(503, 'TOOL_RESULT_PROJECTION_UNAVAILABLE',
        'Tool-result projection could not be installed; refusing unprojected continuation', {
          manualVerificationRequired: true,
        });
    }

    const existing = claims.getClaim(sessionId, expectedGenerationId);
    const parent = readGenerationRow(db, sessionId, expectedGenerationId);
    if (!parent) {
      releaseLock();
      return jsonError(404, 'PARENT_NOT_FOUND', 'Expected generation not found');
    }

    // Pending questions/permissions block manual continuation regardless of
    // parent interruption state; preserve P0 specific blocking codes. If a
    // claimed pre-start child is legitimately waiting for approval, return its
    // identity and waiting reason instead of a bare block/no detail.
    const pendingCode = pendingBlockCode(db, sessionId);
    if (pendingCode) {
      releaseLock();
      if (existing && existing.status === 'claimed') {
        return blockedClaimResponse(db, sessionId, existing, pendingCode);
      }
      return jsonError(409, pendingCode, pendingCode === 'PENDING_PERMISSION'
        ? 'Permission request is pending' : 'Questions are pending', {
          manualVerificationRequired: true,
          ...(existing?.child_generation_id ? {
            generationId: existing.child_generation_id,
            childGenerationId: existing.child_generation_id,
            inProgress: existing.status === 'dispatched',
            claimStatus: existing.status,
          } : {}),
        });
    }

    if (claims.isStopUnresolved(sessionId)) {
      releaseLock();
      return jsonError(409, 'CONTINUE_STOP_UNRESOLVED', 'A previous stop request was not durably recorded; retry stop before continuing', {
        manualVerificationRequired: true,
      });
    }
    if (parent.stop_intent === 'user_cancel') {
      releaseLock();
      return jsonError(409, 'PARENT_USER_CANCELLED', 'Parent task was cancelled by the user', {
        manualVerificationRequired: true,
      });
    }

    const parentTranscript = inspectGenerationTranscript(db, { appSessionId: sessionId, generationId: expectedGenerationId });
    if (parentTranscript.blockingToolCode) {
      releaseLock();
      return jsonError(409, parentTranscript.blockingToolCode,
        'Parent has an unresolved or confirmation-required tool result; manual verification required', {
          handedOff: hasDurableHandoff(db, sessionId, expectedGenerationId),
          manualVerificationRequired: true,
        });
    }
    const persistedParentFailure = parent.business_outcome === 'failed'
      || parentTranscript.hasFailureEvidence
      || hasGenerationErrorEvent(db, sessionId, expectedGenerationId);
    if (persistedParentFailure) {
      // Persisted failure/truncation evidence always wins over any progress
      // text or stale completed marker; never handoff/continue automatically.
      db.prepare(`UPDATE stream_generations SET business_outcome='failed', continuable=0
        WHERE session_id=? AND generation_id=?`).run(sessionId, expectedGenerationId);
      releaseLock();
      return jsonError(409, 'PARENT_FAILED_MANUAL_REQUIRED', 'Parent generation failed; manual verification required', {
        handedOff: hasDurableHandoff(db, sessionId, expectedGenerationId),
        manualVerificationRequired: true,
      });
    }

    // Verify the currently effective skill set (source, active version,
    // commands and content) against A's registered skill digest before reusing
    // or creating a claim. This catches uninstall/version-command drift that
    // does not change agent_skills preference rows.
    const parentSkillDigest = parent.bound_skill_digest ?? null;
    if (parentSkillDigest) {
      const boundAgentId = parent.bound_agent_id || session.agent_id || undefined;
      const runtimeConfig = resolveAgentRuntimeSnapshot(db, boundAgentId).runtimeConfig;
      const currentSkillDigest = await computeCurrentSkillsDigest({
        cwd: parent.bound_cwd || session.sdk_cwd || session.working_directory || session.workspace_directory || process.cwd(),
        mainAgentId: boundAgentId,
        runtimeConfig,
      });
      if (currentSkillDigest !== parentSkillDigest) {
        releaseLock();
        return jsonError(409, 'BOUND_AGENT_CONFIG_CHANGED', 'Effective mounted skills changed after the original turn; continuation refused', {
          manualVerificationRequired: true,
        });
      }
    }

    // Final dispatch-time block decisions evaluated inside the CAS transaction.
    const extraBlock = (): string | null => {
      if (claims.isPreparationStopped(sessionId, preparationId)) return 'CONTINUE_STOPPED_BEFORE_START';
      if (claims.hasPendingSteer(sessionId)) return 'PARENT_STEER_PENDING_MANUAL_REQUIRED';
      const pending = pendingBlockCode(db, sessionId);
      if (pending) return pending;
      if (claims.isStopUnresolved(sessionId)) return 'CONTINUE_STOP_UNRESOLVED';
      const freshParent = readGenerationRow(db, sessionId, expectedGenerationId);
      if (!freshParent) return 'PARENT_NOT_FOUND';
      if (freshParent.stop_intent === 'user_cancel') return 'PARENT_USER_CANCELLED';
      if (freshParent.business_outcome === 'failed' || hasGenerationErrorEvent(db, sessionId, expectedGenerationId)) {
        return 'PARENT_FAILED_MANUAL_REQUIRED';
      }
      const freshTranscript = inspectGenerationTranscript(db, { appSessionId: sessionId, generationId: expectedGenerationId });
      if (freshTranscript.blockingToolCode) return freshTranscript.blockingToolCode;
      if (freshTranscript.hasFailureEvidence) return 'PARENT_FAILED_MANUAL_REQUIRED';
      const cleanInterrupted = isCleanInterruptedManualResume(db, sessionId, expectedGenerationId);
      if (freshTranscript.hasInterruptionEvidence && !cleanInterrupted) return 'PARENT_INCOMPLETE_MANUAL_REQUIRED';
      if (freshParent.terminal_seq !== null || freshParent.business_outcome === 'completed'
        || hasDurableHandoff(db, sessionId, expectedGenerationId)) {
        if (freshTranscript.hasFinalAnswer) return 'ALREADY_COMPLETED';
        if (!cleanInterrupted) return 'PARENT_INCOMPLETE_MANUAL_REQUIRED';
      }
      const freshEligibility = validateParentEligibility(db, {
        sessionId,
        parentGenerationId: expectedGenerationId,
        requireLatest: false,
        requireReceipt: true,
      });
      if (!freshEligibility.ok) return freshEligibility.code;
      try {
        assertToolResultProjectionSafe(readEffectiveContextMessages(db, sessionId));
      } catch (error) {
        return (error as { code?: string }).code ?? 'CONTINUE_TOOL_RESULT_UNSAFE';
      }
      if (lacksCompletionEvidence(freshTranscript)) return 'PARENT_INCOMPLETE_MANUAL_REQUIRED';
      const freshBound = resolveBoundContinuationConfig(db, sessionId, freshParent);
      if (!freshBound.ok) return freshBound.code;
      return null;
    };

    let prepared: { claim: ContinueClaimRow } | undefined;
    let dispatch: DispatchClaimResult | undefined;

    if (existing) {
      let currentExisting = existing;
      if (currentExisting.status !== 'claimed') {
        const reopened = reopenAutoClaimForManualCAS(db, sessionId, expectedGenerationId, Date.now(), preparationId);
        if (!reopened) {
          const resp = existingClaimResponse(db, sessionId, currentExisting, { allowFinalize: true, callerLockId: lockId }).response;
          releaseLock();
          return resp;
        }
        const refreshed = claims.getClaim(sessionId, expectedGenerationId);
        if (!refreshed) {
          const resp = existingClaimResponse(db, sessionId, currentExisting, { allowFinalize: true, callerLockId: lockId }).response;
          releaseLock();
          return resp;
        }
        currentExisting = refreshed;
      }
      if (!stillHoldsSessionLock()) {
        const resp = currentClaimReadOnlyResponse();
        releaseLock();
        return resp;
      }
      if (isShutdownBlocked()) {
        claims.setClaimStatus(sessionId, expectedGenerationId, 'rejected', 'shutdown_before_start');
        releaseLock();
        return jsonError(503, 'SHUTDOWN_IN_PROGRESS', 'Application shutdown is in progress', {
          started: false,
          retryable: true,
        });
      }
      if (!currentExisting.child_generation_id) {
        // Reopened undispatched auto claim without a child yet: prepare cleanly
        // into the normal manual-continue path so it can dispatch once.
        try {
          prepared = claims.prepareManualClaim({
            sessionId,
            parentGenerationId: expectedGenerationId,
            preparationId,
          });
        } catch (error) {
          releaseLock();
          if (error instanceof ContinueClaimError) {
            return jsonError(error.httpStatus, error.code, error.message, {
              ...(error.details ?? {}), manualVerificationRequired: true,
            });
          }
          throw error;
        }
      } else {
        claims.adoptClaimPreparation(sessionId, expectedGenerationId, preparationId);
        // A pre-start claimed child (e.g. waiting on approval) can still start
        // once preconditions clear, but never after parent completion/binding drift.
        const cleanInterruptedParent = isCleanInterruptedManualResume(db, sessionId, expectedGenerationId);
        const parentChanged = !cleanInterruptedParent && (parent.terminal_seq !== null
          || parent.business_outcome === 'completed'
          || hasDurableHandoff(db, sessionId, expectedGenerationId));
        if (parentChanged) {
          claims.setClaimStatus(sessionId, expectedGenerationId, 'rejected', 'parent_completed');
          releaseLock();
          return jsonError(409, 'ALREADY_COMPLETED', 'Parent already completed before dispatch', {
            manualVerificationRequired: true,
          });
        }
        const boundExisting = resolveBoundContinuationConfig(db, sessionId, parent);
        if (!boundExisting.ok) {
          claims.setClaimStatus(sessionId, expectedGenerationId, 'rejected', boundExisting.code.toLowerCase());
          releaseLock();
          return jsonError(409, boundExisting.code, boundExisting.message, {
            ...(boundExisting.details ?? {}), manualVerificationRequired: true,
          });
        }
        if (claims.isPreparationStopped(sessionId, preparationId)) {
          const resp = stopPreparedClaimResponse(lockId);
          releaseLock();
          return resp;
        }
        if (!stillHoldsSessionLock()) {
          const resp = currentClaimReadOnlyResponse();
          releaseLock();
          return resp;
        }
        prepared = { claim: currentExisting };
      }
      if (isShutdownBlocked()) {
        claims.setClaimStatus(sessionId, expectedGenerationId, 'rejected', 'shutdown_before_start');
        releaseLock();
        return jsonError(503, 'SHUTDOWN_IN_PROGRESS', 'Application shutdown is in progress', {
          started: false,
          retryable: true,
        });
      }
      dispatch = claims.dispatchClaim({
        sessionId,
        parentGenerationId: expectedGenerationId,
        holderLockId: lockId,
        extraBlock,
      });
      if (!dispatch.dispatched) {
        releaseLock();
        const latestClaim = dispatch.claim ?? currentExisting;
        if (latestClaim.status === 'claimed' && dispatch.blockCode) {
          return blockedClaimResponse(db, sessionId, latestClaim, dispatch.blockCode);
        }
        return existingClaimResponse(db, sessionId, latestClaim, { allowFinalize: true, callerLockId: lockId }).response;
      }
      prepared = { claim: dispatch.claim ?? prepared.claim };
    } else {
      // A real durable handoff is only proof of handoff. Completion additionally
      // requires a real final assistant answer and no failure evidence; never
      // treat a pre-written completed marker without commit_token as success.
      const durableHandoffNow = hasDurableHandoff(db, sessionId, expectedGenerationId);
      const cleanInterruptedParent = isCleanInterruptedManualResume(db, sessionId, expectedGenerationId);
      if (durableHandoffNow) {
        const handoffTranscript = parentTranscript;
        if (parent.business_outcome === 'failed' || handoffTranscript.hasFailureEvidence) {
          db.prepare(`UPDATE stream_generations SET business_outcome='failed', continuable=0
            WHERE session_id=? AND generation_id=?`).run(sessionId, expectedGenerationId);
          releaseLock();
          return jsonError(409, 'PARENT_FAILED_MANUAL_REQUIRED', 'Parent generation failed; manual verification required', {
            handedOff: true, manualVerificationRequired: true,
          });
        }
        if (!handoffTranscript.hasFinalAnswer || parent.business_outcome === 'interrupted') {
          if (!cleanInterruptedParent) {
            const effectiveOutcome = parent.business_outcome === 'completed' ? 'interrupted' : parent.business_outcome;
            if (parent.business_outcome === 'completed') {
              db.prepare(`UPDATE stream_generations SET business_outcome='interrupted'
                WHERE session_id=? AND generation_id=?`).run(sessionId, expectedGenerationId);
            }
            releaseLock();
            return jsonError(409, 'PARENT_INCOMPLETE_MANUAL_REQUIRED',
              'Parent generation was handed off without a real final assistant answer; manual verification required', {
                handedOff: true,
                businessOutcome: effectiveOutcome,
                manualVerificationRequired: true,
              });
          }
        } else {
          releaseLock();
          return jsonError(409, 'ALREADY_COMPLETED', 'Parent task already completed', {
            handedOff: true,
          });
        }
      }
      if (!cleanInterruptedParent && (parent.state === 'persisted-awaiting-reconciliation' || parent.state === 'reconciled')) {
        releaseLock();
        return jsonError(409, 'PARENT_HANDOFF_PENDING', 'Parent state has no durable handoff proof; manual verification required', {
          handedOff: false, manualVerificationRequired: true,
        });
      }

      // Same-generation real answer + durable receipts: only complete the real
      // handoff; never rerun the model or create a continuation child.
      const verifyBefore = verifyGenerationHandoff(db, { appSessionId: sessionId, generationId: expectedGenerationId });
      if (!cleanInterruptedParent && (parentTranscript.hasInterruptionEvidence || verifyBefore.hasInterruptionEvidence)) {
        releaseLock();
        return jsonError(409, 'PARENT_INCOMPLETE_MANUAL_REQUIRED',
          'Parent generation ended without a real final assistant answer; manual verification required', {
            handedOff: false,
            businessOutcome: 'interrupted',
            manualVerificationRequired: true,
          });
      }
      const completeAnswerProof = verifyBefore.ready && verifyBefore.hasAssistantAnswer
        && !verifyBefore.hasFailureEvidence && !verifyBefore.blockingToolCode
        && !verifyBefore.hasInterruptionEvidence
        && parent.stop_intent === 'none';
      if (!cleanInterruptedParent && (completeAnswerProof || (parent.terminal_seq !== null && verifyBefore.ready))) {
        const result = tryFinalizeDurableGeneration(db, sessionId, expectedGenerationId, {
          allowTerminalFromRunningProof: parent.terminal_seq === null,
        });
        if (result.finalized) {
          releaseLock();
          if (result.row?.business_outcome === 'failed') {
            return jsonError(409, 'PARENT_FAILED_MANUAL_REQUIRED', 'Parent generation failed; manual verification required', {
              handedOff: true, manualVerificationRequired: true,
            });
          }
          if (result.row?.business_outcome === 'interrupted') {
            return jsonError(409, 'PARENT_INCOMPLETE_MANUAL_REQUIRED',
              'Parent generation ended without a real final assistant answer; manual verification required', {
                handedOff: true,
                businessOutcome: 'interrupted',
                manualVerificationRequired: true,
              });
          }
          return jsonError(409, 'ALREADY_COMPLETED', 'Parent task already completed', {
            handedOff: true,
          });
        }
        releaseLock();
        return jsonError(409, 'PARENT_HANDOFF_PENDING', 'Parent handoff is not durably complete yet; retry after drain or verify manually', {
          handedOff: false,
          retryable: true,
          manualVerificationRequired: true,
          reason: result.verify.reason ?? 'handoff not durable',
        });
      }

      if (!cleanInterruptedParent && parent.business_outcome === 'completed') {
        releaseLock();
        return jsonError(409, 'PARENT_HANDOFF_PENDING', 'Parent is marked completed without durable handoff proof; manual verification required', {
          handedOff: false, manualVerificationRequired: true,
        });
      }

      if (!cleanInterruptedParent && parent.terminal_seq !== null) {
        releaseLock();
        return jsonError(409, 'PARENT_HANDOFF_PENDING', 'Parent generation ended without durable handoff proof', {
          handedOff: false, manualVerificationRequired: true,
          reason: verifyBefore.reason ?? 'receipt proof unavailable',
        });
      }

      // Strict parent eligibility inside transaction-adjacent checks; includes
      // origin, sealed/journal proof, strict expected generation, continuation
      // flag, no active producer/lease, and original receipt on effective branch.
      const eligibility = validateParentEligibility(db, {
        sessionId,
        parentGenerationId: expectedGenerationId,
        requireLatest: true,
        requireReceipt: true,
      });
      if (!eligibility.ok) {
        releaseLock();
        return jsonError(409, eligibility.code, eligibility.message, {
          ...(eligibility.details ?? {}), manualVerificationRequired: true,
        });
      }
      // Tool safety preflight on the exact SDK effective model context. Catches
      // contextAppend=false results that never enter model context, ambiguous
      // pairing, synthetic abort errors, and unknown side-effect outcomes before
      // any claim/child/model call.
      const effectiveContext = readEffectiveContextMessages(db, sessionId);
      try {
        assertToolResultProjectionSafe(effectiveContext);
      } catch (error) {
        releaseLock();
        const code = (error as { code?: string }).code ?? 'CONTINUE_TOOL_RESULT_UNSAFE';
        return jsonError(409, code, error instanceof Error ? error.message : String(error), {
          manualVerificationRequired: true,
          ...((error as { details?: Record<string, unknown> }).details ?? {}),
        });
      }

      // Strict bound expert/provider/model/cwd validation BEFORE claim/child.
      const boundBefore = resolveBoundContinuationConfig(db, sessionId, parent);
      if (!boundBefore.ok) {
        releaseLock();
        return jsonError(409, boundBefore.code, boundBefore.message, {
          ...(boundBefore.details ?? {}), manualVerificationRequired: true,
        });
      }

      if (lacksCompletionEvidence(parentTranscript)) {
        releaseLock();
        return jsonError(409, 'PARENT_INCOMPLETE_MANUAL_REQUIRED',
          'Parent generation has assistant text without normal-end completion evidence; manual verification required', {
            handedOff: hasDurableHandoff(db, sessionId, expectedGenerationId),
            manualVerificationRequired: true,
          });
      }

      if (claims.isPreparationStopped(sessionId, preparationId)) {
        releaseLock();
        return stopPreparationResponse();
      }
      if (isShutdownBlocked()) {
        releaseLock();
        return jsonError(503, 'SHUTDOWN_IN_PROGRESS', 'Application shutdown is in progress', { started: false, retryable: true });
      }
      if (!stillHoldsSessionLock()) {
        const resp = currentClaimReadOnlyResponse();
        releaseLock();
        return resp;
      }
      try {
        prepared = claims.prepareManualClaim({
          sessionId,
          parentGenerationId: expectedGenerationId,
          preparationId,
        });
      } catch (error) {
        releaseLock();
        if (error instanceof ContinueClaimError) {
          return jsonError(error.httpStatus, error.code, error.message, {
            ...(error.details ?? {}), manualVerificationRequired: true,
          });
        }
        throw error;
      }

      if (claims.isPreparationStopped(sessionId, preparationId)) {
        const resp = stopPreparedClaimResponse(lockId);
        releaseLock();
        return resp;
      }
      if (isShutdownBlocked()) {
        // Already claimed (unstarted): reject cleanly inside the lock so no orphan remains.
        claims.setClaimStatus(sessionId, expectedGenerationId, 'rejected', 'shutdown_before_start');
        releaseLock();
        return jsonError(503, 'SHUTDOWN_IN_PROGRESS', 'Application shutdown is in progress', { started: false, retryable: true });
      }
      dispatch = claims.dispatchClaim({
        sessionId,
        parentGenerationId: expectedGenerationId,
        holderLockId: lockId,
        extraBlock,
      });
      if (!dispatch.dispatched) {
        releaseLock();
        if (dispatch.claim && dispatch.claim.status === 'claimed' && dispatch.blockCode) {
          return blockedClaimResponse(db, sessionId, dispatch.claim, dispatch.blockCode);
        }
        if (dispatch.claim && dispatch.claim.status !== 'dispatched') {
          return existingClaimResponse(db, sessionId, dispatch.claim, { allowFinalize: true, callerLockId: lockId }).response;
        }
        if (dispatch.claim) {
          return jsonError(409, dispatch.blockCode ?? 'CONTINUE_NOT_DISPATCHABLE',
            'Continuation could not be dispatched', {
              inProgress: true,
              started: false,
              generationId: dispatch.claim.child_generation_id,
              manualVerificationRequired: true,
            });
        }
        return jsonError(409, dispatch.blockCode ?? 'CONTINUE_NOT_DISPATCHABLE',
          'Continuation could not be dispatched', { started: false });
      }
    }

    if (!prepared?.claim.child_generation_id) {
      releaseLock();
      return jsonError(500, 'CONTINUE_CHILD_MISSING', 'Continuation child disappeared before dispatch');
    }
    const childGenerationId = prepared.claim.child_generation_id;
    const chainId = prepared.claim.chain_id;

    // Strict post-dispatch revalidation before touching the model. If the
    // binding drifted between claim and send, fail closed and never dispatch.
    const childRow = readGenerationRow(db, sessionId, childGenerationId);
    if (!childRow) {
      releaseLock();
      return jsonError(500, 'CONTINUE_CHILD_MISSING', 'Continuation child disappeared before dispatch');
    }
    const boundAfter = resolveBoundContinuationConfig(db, sessionId, childRow);
    if (!boundAfter.ok) {
      claims.setClaimStatus(sessionId, expectedGenerationId, 'rejected', boundAfter.code.toLowerCase());
      releaseLock();
      return jsonError(409, boundAfter.code, boundAfter.message, {
        ...(boundAfter.details ?? {}), manualVerificationRequired: true,
      });
    }
    const bound = boundAfter.config;

    const ownerAfter = resolveOwnerPromptProof(db, sessionId, expectedGenerationId)
      ?? (prepared.claim.owner_prompt_id
        ? { ownerPromptId: prepared.claim.owner_prompt_id, recordId: '', messageId: '' }
        : null);
    const ownerPromptId = ownerAfter?.ownerPromptId ?? prepared.claim.owner_prompt_id ?? expectedGenerationId;
    const finalReminder = [
      `Internal continuation of interrupted task (owner_prompt_id=${ownerPromptId}; parent_generation_id=${expectedGenerationId}; continuation_generation_id=${childGenerationId}).`,
      'Resume the original task from durable conversation history without treating this instruction as a new user message.',
      'Missing tool results in the request context are interrupted/unknown: never assume they succeeded.',
      'Never repeat or replay a potentially side-effecting external tool whose result is unknown; ask the user to verify manually.',
    ].join(' ');
    const effectivePrompt = ownerAfter?.ownerPromptId
      ? `Continue the interrupted task using owner prompt ${ownerAfter.ownerPromptId} on the current effective branch. Do not repeat already committed tool side effects.`
      : `Continue the interrupted task ${expectedGenerationId} on the current effective branch. Do not repeat already committed tool side effects.`;

    if (claims.isPreparationStopped(sessionId, preparationId)) {
      const resp = stopPreparedClaimResponse(lockId, true);
      releaseLock();
      return resp;
    }
    // Record C's own session-lock lease as its durable holder identity so
    // cross-process retries can distinguish a live C from stale producer rows.
    db.prepare('UPDATE stream_generations SET holder_lock_id=COALESCE(holder_lock_id, ?) WHERE session_id=? AND generation_id=?')
      .run(lockId, sessionId, childGenerationId);
    const registry = getStreamRegistry();
    const store = new StreamGenerationStore(db);
    let collectorStream: ReadableStream<AgentRuntimeEvent>;
    let generation: { generationId: string; terminalObserved: Promise<number> };
    try {
      const registered = registry.register(
        sessionId,
        (abortController, generationId) => streamChat({
          prompt: effectivePrompt,
          sessionId,
          generationId,
          sdkSessionId: session.sdk_session_id || undefined,
          model: bound.model,
          modelSelectionId: bound.modelSelectionId,
          appendSystemPrompt: finalSystemPrompt || undefined,
          workingDirectory: bound.cwd,
          abortController,
          permissionMode: 'acceptEdits',
          toolTimeoutSeconds: 300,
          provider: bound.provider,
          providerId: bound.providerId || undefined,
          sessionProviderId: session.provider_id || undefined,
          getPermissionProfile: () => (getSession(sessionId)?.permission_profile as 'default' | 'relaxed' | 'full_access') || 'default',
          thinking: { type: 'adaptive' },
          effort: (session.effort ?? undefined) as 'low' | 'medium' | 'high' | 'max' | undefined,
          enableFileCheckpointing: false,
          autoTrigger: true,
          agentId: bound.agentId,
          continuationReminder: finalReminder,
          ...createRuntimeCallbacks(sessionId),
        }),
        {
          sdkSessionId: session.sdk_session_id || '',
          lifecycle: store,
          generationId: childGenerationId,
          originKind: 'continuation',
          chainId: chainId ?? undefined,
          boundProviderId: bound.providerId || null,
          boundModel: bound.model ?? null,
          boundModelSelectionId: bound.modelSelectionId ?? null,
          boundCwd: bound.cwd,
          boundAgentId: bound.agentId ?? null,
          registerGeneration: false,
        },
      );
      collectorStream = registered.collectorStream;
      generation = registered.generation;
    } catch (error) {
      claims.setClaimStatus(sessionId, expectedGenerationId, 'rejected', 'start_failed');
      releaseLock();
      return jsonError(409, 'CONTINUE_START_FAILED', error instanceof Error ? error.message : String(error), {
        manualVerificationRequired: true,
      });
    }

    streamStarted = true;
    const lockRenewalInterval = setInterval(() => {
      try { renewSessionLock(sessionId, lockId, 600); } catch { /* best effort */ }
    }, 60_000);
    const telegramNotifyOpts = {
      sessionId,
      sessionTitle: session.title && session.title !== 'New Chat' ? session.title : '继续任务',
      workingDirectory: bound.cwd,
    };
    collectStreamResponse(
      collectorStream,
      sessionId,
      telegramNotifyOpts,
      () => {
        clearInterval(lockRenewalInterval);
        releaseLock();
        try { setSessionRuntimeStatus(sessionId, 'idle'); } catch { /* best effort */ }
      },
      generation,
    );

    return NextResponse.json({
      sessionId,
      started: true,
      status: 'dispatched',
      parentGenerationId: expectedGenerationId,
      generationId: childGenerationId,
      childGenerationId,
      ownerPromptId: ownerAfter?.ownerPromptId ?? prepared.claim.owner_prompt_id ?? null,
      reason: 'manual',
      chainId,
      handedOff: false,
      taskSeq: childRow.task_seq,
      inputVersion: childRow.input_version,
      claim: {
        status: 'dispatched',
        dispatchAttempts: dispatch?.claim?.dispatch_attempts ?? prepared.claim.dispatch_attempts ?? 0,
        updatedAt: dispatch.claim?.updated_at ?? Date.now(),
        rejectReason: null,
      },
    }, { status: 200, headers: { 'content-type': 'application/json' } });
  } finally {
    // On the successful path the stream registry/collector owns lock release.
    if (lockHeld) {
      const registry = getStreamRegistry();
      const active = registry.getSnapshot(sessionId)?.phase === 'active';
      if (!active) releaseLock();
    }
  }
  } finally {
    closePreparation();
  }
}
