import { randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  ContinueClaimError,
  ContinueClaimStore,
  getDb,
  getSession,
  getSetting,
  acquireSessionLock,
  releaseSessionLock,
  renewSessionLock,
  setSessionRuntimeStatus,
  StreamGenerationStore,
} from '@/lib/db';
import { getPendingQuestions } from '@/lib/question-registry';
import { getStreamRegistry } from '@/lib/stream-registry';
import { streamChat } from '@/lib/agent-client';
import { resolveProvider as resolveProviderUnified } from '@/lib/provider-resolver';
import { finalizeGeneration } from '@/lib/session-store/generation';
import { readSessionOrigin } from '@/lib/session-store/origins';
import { projectMissingToolResults } from '@/lib/agent-client/tool-result-projection';
import type { NormalizedMessageParam } from '@zerone-agent/agent-sdk';
import { collectStreamResponse } from '../_stream-collector';
import { createRuntimeCallbacks } from '../_runtime-callbacks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ClaimStore = ContinueClaimStore;

function errorResponse(status: number, body: Record<string, unknown>): NextResponse {
  return NextResponse.json(body, { status });
}

function existingClaimResponse(sessionId: string, claim: ReturnType<ClaimStore['getClaim']>) {
  if (!claim) return errorResponse(404, { code: 'CONTINUE_CLAIM_NOT_FOUND', error: 'Continuation claim not found' });
  const base = {
    sessionId,
    generationId: claim.child_generation_id,
    childGenerationId: claim.child_generation_id,
    parentGenerationId: claim.parent_generation_id,
    chainId: claim.chain_id,
    status: claim.status,
  };
  if (claim.status === 'dispatched' || claim.status === 'completed') {
    return NextResponse.json({ ...base, started: false });
  }
  const code = claim.reject_reason === 'user_cancel'
    ? 'CONTINUE_REVOKED_BY_STOP'
    : claim.status === 'expired'
      ? 'CONTINUE_CLAIM_EXPIRED'
      : 'CONTINUE_CLAIM_UNAVAILABLE';
  return errorResponse(409, {
    ...base,
    started: false,
    code,
    error: `Continuation claim is ${claim.status}${claim.reject_reason ? ` (${claim.reject_reason})` : ''}`,
  });
}

function pendingBlockCode(sessionId: string, db: ReturnType<typeof getDb>): string | null {
  if (db.prepare("SELECT 1 FROM permission_requests WHERE session_id=? AND status='pending' LIMIT 1").get(sessionId)) {
    return 'PENDING_PERMISSION';
  }
  if (getPendingQuestions(sessionId).length > 0) return 'PENDING_QUESTIONS';
  const snapshot = getStreamRegistry().getSnapshot(sessionId);
  if (snapshot?.phase === 'active' && snapshot.pendingPermission) return 'PENDING_PERMISSION';
  if (snapshot?.phase === 'active' && snapshot.pendingQuestions.length > 0) return 'PENDING_QUESTIONS';
  return null;
}

/** Current effective branch only: never borrow tool results across branches. */
function readEffectiveContextMessages(db: ReturnType<typeof getDb>, sessionId: string): NormalizedMessageParam[] {
  const rows = db.prepare(`
    SELECT r.message_json AS messageJson
    FROM chat_sessions c
    JOIN sdk_sessions s ON s.session_id = c.sdk_session_id
    JOIN sdk_branch_effective e ON e.session_id = s.session_id AND e.branch_id = s.current_branch_id
    JOIN sdk_message_records r ON r.record_id = e.record_id
    WHERE c.id = ? AND r.kind = 'message'
    ORDER BY e.ordinal
  `).all(sessionId) as { messageJson: string }[];
  const messages: NormalizedMessageParam[] = [];
  for (const row of rows) {
    const parsed = JSON.parse(row.messageJson) as NormalizedMessageParam;
    if (parsed.role === 'user' || parsed.role === 'assistant') messages.push(parsed);
  }
  return messages;
}

/**
 * P0 manual continuation entry. Automatic callers (P1/P2) are intentionally not
 * wired here; every claim created here is reason='manual' regardless of body.
 */
export async function POST(request: NextRequest) {
  let sessionId = '';
  let lockId: string | undefined;
  let lockHeld = false;
  let dispatchedClaim: { parentGenerationId: string; childGenerationId: string } | undefined;

  try {
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      return errorResponse(400, { code: 'INVALID_BODY', error: 'JSON body is required' });
    }
    const rawSessionId = body.sessionId ?? body.session_id;
    const expectedGenerationId = body.expectedGenerationId;
    if (typeof rawSessionId !== 'string' || !rawSessionId) {
      return errorResponse(400, { code: 'SESSION_REQUIRED', error: 'sessionId is required' });
    }
    if (typeof expectedGenerationId !== 'string' || !expectedGenerationId) {
      return errorResponse(400, { code: 'EXPECTED_GENERATION_REQUIRED', error: 'expectedGenerationId is required' });
    }
    sessionId = rawSessionId;

    const db = getDb();
    const session = getSession(sessionId);
    if (!session) return errorResponse(404, { code: 'SESSION_NOT_FOUND', error: 'Session not found' });
    if (session.status !== 'active' || readSessionOrigin(db, sessionId)?.deleted) {
      return errorResponse(403, { code: 'SESSION_FORBIDDEN', error: 'Archived or deleted sessions cannot be continued' });
    }

    const claims = new ContinueClaimStore(db);
    const parentId = expectedGenerationId;

    // Retry/dedup path precedes staleness and latest-generation checks: an
    // already-claimed A returns its same C status even after newer work exists.
    const existingClaim = claims.getClaim(sessionId, parentId);
    if (existingClaim && existingClaim.status !== 'claimed') {
      return existingClaimResponse(sessionId, existingClaim);
    }

    if (!existingClaim) {
      const activeSnapshot = getStreamRegistry().getSnapshot(sessionId);
      if (activeSnapshot?.phase === 'active') {
        return errorResponse(409, { code: 'SESSION_BUSY', error: 'Session already has an active stream' });
      }
      const latestId = claims.getLatestGenerationId(sessionId);
      if (latestId !== parentId) {
        return errorResponse(409, {
          code: 'STALE_EXPECTED_GENERATION',
          error: 'expectedGenerationId is not the latest generation',
          latestGenerationId: latestId ?? null,
        });
      }

      const parent = claims.getGeneration(sessionId, parentId)!;
      if (parent.stop_intent === 'user_cancel') {
        return errorResponse(409, { code: 'PARENT_USER_CANCELLED', error: 'Parent task was cancelled by the user' });
      }

      const control = db.prepare('SELECT sealed FROM sdk_generation_control WHERE app_session_id=? AND generation_id=?')
        .get(sessionId, parentId) as { sealed: number } | undefined;
      const alreadyPersisted = parent.business_outcome === 'completed' || parent.commit_token !== null
        || parent.state === 'persisted-awaiting-reconciliation' || parent.state === 'reconciled';
      const completedProof = parent.terminal_seq !== null && control?.sealed === 1;

      // A finished parent never reruns: perform missing durable handoff only.
      if (alreadyPersisted || completedProof) {
        let handedOff = false;
        if (!alreadyPersisted && parent.commit_token === null && parent.terminal_seq !== null && parent.interrupted_at === null) {
          const activeProducers = db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND generation_id=? AND ended=0 LIMIT 1')
            .get(sessionId, parentId);
          const activeLease = db.prepare(`SELECT 1 FROM sdk_session_bindings b JOIN sdk_root_leases l ON l.root_session_id=b.root_session_id
            WHERE b.app_session_id=? AND l.expires_at_ms>? LIMIT 1`).get(sessionId, Date.now());
          if (!activeProducers && !activeLease) {
            try {
              finalizeGeneration(db, { appSessionId: sessionId, generationId: parentId });
              handedOff = true;
            } catch (error) {
              console.warn('[chat/continue] Completed parent handoff deferred:', error);
            }
          }
        }
        claims.markCompletedOutcome(sessionId, parentId);
        return errorResponse(409, {
          code: 'ALREADY_COMPLETED',
          error: 'Parent generation already completed; no continuation model call started',
          generationId: parentId,
          handedOff: handedOff || alreadyPersisted,
        });
      }

      if (parent.origin_kind && ['cron', 'bridge', 'compact'].includes(parent.origin_kind)) {
        return errorResponse(409, { code: 'PARENT_ORIGIN_INELIGIBLE', error: `Cannot continue ${parent.origin_kind} generation` });
      }

      const block = pendingBlockCode(sessionId, db);
      if (block) {
        return errorResponse(409, { code: block, error: 'Resolve pending permissions or questions before continuing' });
      }

      // Unknown result of an externally side-effecting tool -> manual verification,
      // never a model turn that could silently repeat the external write.
      const projection = projectMissingToolResults(readEffectiveContextMessages(db, sessionId));
      const sideEffects = projection.missing.filter(item => item.sideEffect);
      if (sideEffects.length > 0) {
        return errorResponse(409, {
          code: 'SIDE_EFFECT_RESULT_UNKNOWN',
          error: 'Tool results are unknown for potentially side-effecting tools; manual verification required',
          manualVerificationRequired: true,
          tools: sideEffects.map(({ id, name }) => ({ id, name })),
        });
      }
    }

    // Prepare (or reuse) the durable claim + child generation C.
    const prepared = existingClaim
      ? { claim: existingClaim, childStartedAt: claims.getGeneration(sessionId, existingClaim.child_generation_id!)?.started_at ?? existingClaim.armed_at, reused: true }
      : claims.prepareManualClaim({ sessionId, parentGenerationId: parentId });

    if (prepared.claim.status !== 'claimed' || !prepared.claim.child_generation_id) {
      return existingClaimResponse(sessionId, prepared.claim);
    }
    const childGenerationId = prepared.claim.child_generation_id;

    // A second concurrent HTTP caller must not fail with a different C or cause
    // a second SDK dispatch. Only the lock holder proceeds to the dispatch CAS.
    const candidateLockId = randomBytes(8).toString('hex');
    if (!acquireSessionLock(sessionId, candidateLockId, `continue-${process.pid}`, 600)) {
      const current = claims.getClaim(sessionId, parentId);
      if (current?.status === 'dispatched' || current?.status === 'completed') {
        return existingClaimResponse(sessionId, current);
      }
      return NextResponse.json({
        sessionId,
        started: false,
        status: current?.status ?? 'claimed',
        code: 'CONTINUE_DISPATCH_IN_PROGRESS',
        generationId: childGenerationId,
        childGenerationId,
        parentGenerationId: parentId,
        chainId: prepared.claim.chain_id,
      }, { status: 202 });
    }
    lockId = candidateLockId;
    lockHeld = true;

    const dispatch = claims.dispatchClaim({
      sessionId,
      parentGenerationId: parentId,
      extraBlock: () => pendingBlockCode(sessionId, db),
    });
    if (!dispatch.dispatched) {
      releaseSessionLock(sessionId, lockId);
      lockHeld = false;
      const claim = dispatch.claim ?? claims.getClaim(sessionId, parentId);
      if (claim?.status === 'dispatched' || claim?.status === 'completed') {
        return existingClaimResponse(sessionId, claim);
      }
      if (claim?.status === 'rejected' || claim?.status === 'expired') {
        return existingClaimResponse(sessionId, claim);
      }
      return errorResponse(409, {
        code: dispatch.blockCode ?? 'CONTINUE_NOT_DISPATCHABLE',
        error: 'Continuation claim could not be dispatched under current preconditions',
        started: false,
        generationId: childGenerationId,
        childGenerationId,
      });
    }
    dispatchedClaim = { parentGenerationId: parentId, childGenerationId };

    const workingDirectory = session.sdk_cwd || session.working_directory || session.workspace_directory || undefined;
    const effectiveModel = session.model || getSetting('default_model') || undefined;
    const effectiveProviderId = session.provider_id || '';
    const resolved = resolveProviderUnified({
      providerId: effectiveProviderId || undefined,
      sessionProviderId: session.provider_id || undefined,
      model: session.model || undefined,
      sessionModel: session.model || undefined,
    });
    const resolvedProvider = resolved.provider;
    const claim = dispatch.claim!;
    const reminder = [
      `Internal continuation of interrupted task (owner_prompt_id=${claim.owner_prompt_id ?? parentId}; parent_generation_id=${parentId}; continuation_generation_id=${childGenerationId}).`,
      'Resume the original task from durable conversation history without treating this instruction as a new user message.',
      'Missing tool results in the request context are interrupted/unknown: never assume they succeeded.',
      'Never repeat or replay a potentially side-effecting external tool whose result is unknown; ask the user to verify manually.',
    ].join(' ');

    setSessionRuntimeStatus(sessionId, 'running');
    const registry = getStreamRegistry();
    const { collectorStream, generation } = registry.register(
      sessionId,
      (abortController, generationId) => streamChat({
        prompt: '',
        sessionId,
        generationId,
        sdkSessionId: session.sdk_session_id || undefined,
        model: resolved.model || effectiveModel,
        modelSelectionId: session.model_selection_id || undefined,
        workingDirectory,
        abortController,
        permissionMode: 'acceptEdits',
        provider: resolvedProvider,
        providerId: effectiveProviderId || undefined,
        sessionProviderId: session.provider_id || undefined,
        getPermissionProfile: () => (getSession(sessionId)?.permission_profile as 'default' | 'relaxed' | 'full_access') || 'default',
        enableFileCheckpointing: false,
        autoTrigger: true,
        continuationReminder: reminder,
        ...createRuntimeCallbacks(sessionId),
      }),
      {
        sdkSessionId: session.sdk_session_id || '',
        lifecycle: new StreamGenerationStore(db),
        generationId: childGenerationId,
        startedAt: prepared.childStartedAt,
        originKind: 'continuation',
        chainId: claim.chain_id,
        registerGeneration: false,
      },
    );

    const renewalInterval = setInterval(() => {
      try { renewSessionLock(sessionId, lockId!, 600); } catch { /* best effort */ }
    }, 60_000);
    const onCollectorComplete = () => {
      clearInterval(renewalInterval);
      try {
        releaseSessionLock(sessionId, lockId!);
        setSessionRuntimeStatus(sessionId, 'idle');
      } catch { /* best effort */ }
    };
    const telegramNotifyOpts = {
      sessionId,
      sessionTitle: session.title !== 'New Chat' ? session.title : undefined,
      workingDirectory: session.working_directory,
    };
    void collectStreamResponse(collectorStream, sessionId, telegramNotifyOpts, onCollectorComplete, generation);

    return NextResponse.json({
      sessionId,
      started: true,
      status: 'dispatched',
      generationId: childGenerationId,
      childGenerationId,
      parentGenerationId: parentId,
      chainId: claim.chain_id,
    });
  } catch (error) {
    if (sessionId && lockId && lockHeld) {
      try {
        releaseSessionLock(sessionId, lockId);
        setSessionRuntimeStatus(sessionId, 'idle', error instanceof Error ? error.message : String(error));
      } catch { /* best effort */ }
    }
    if (error instanceof ContinueClaimError) {
      return errorResponse(error.httpStatus, { code: error.code, error: error.message, ...error.details });
    }
    if (dispatchedClaim) {
      // Never blindly redispatch an attempt that failed after winning CAS.
      try {
        new ContinueClaimStore(getDb()).setClaimStatus(
          sessionId, dispatchedClaim.parentGenerationId, 'uncertain', 'start_failed',
        );
      } catch { /* best effort */ }
      return errorResponse(500, {
        code: 'CONTINUE_START_UNCERTAIN',
        status: 'uncertain',
        error: error instanceof Error ? error.message : 'Continuation start failed',
        generationId: dispatchedClaim.childGenerationId,
      });
    }
    return errorResponse(500, { error: error instanceof Error ? error.message : 'Internal server error' });
  }
}
