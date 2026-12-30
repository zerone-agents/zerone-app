import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  ContinueClaimStore,
  StreamGenerationStore,
  getSession,
  releaseSessionLock,
  renewSessionLock,
  setSessionRuntimeStatus,
} from './db';
import { runtimeOwner } from './db/runtime-owner';
import { withSessionStoreMutation } from './session-store/write-barrier';
import {
  readGenerationRow,
  readEffectiveContextMessages,
  resolveBoundContinuationConfig,
  resolveOwnerPromptProof,
} from './continuation-guards';
import { assertToolResultProjectionSafe } from './agent-client/tool-result-projection';
import { streamChat } from './agent-client';
import { getStreamRegistry } from './stream-registry';
import { collectStreamResponse } from '@/app/api/chat/_stream-collector';
import { createRuntimeCallbacks } from '@/app/api/chat/_runtime-callbacks';
import { isShutdownBlocked } from './shutdown-gate';
import type { AgentRuntimeEvent } from '@/types';
import type { InternalAutoResumeContext } from './auto-resume-internal';

/**
 * Atomically acquire the session lock and mark `runtime_status = 'running'`
 * inside the same SQLite transaction so `/steer` sees the session as busy
 * immediately before first packet and no race window exists.
 */
export function acquireAutoResumeSessionLock(
  db: Database.Database,
  sessionId: string,
  ttlSec: number = 300,
): { acquired: boolean; lockId?: string; release?: () => void } {
  const lockId = `auto-resume-${randomUUID()}`;
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString().replace('T', ' ').split('.')[0];
  const acquireTx = db.transaction(() => {
    db.prepare('DELETE FROM session_runtime_locks WHERE expires_at <= ?').run(now);
    try {
      db.prepare(
        'INSERT INTO session_runtime_locks (session_id, lock_id, owner, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(sessionId, lockId, runtimeOwner('continue'), expiresAt, now, now);
    } catch {
      return false;
    }
    withSessionStoreMutation(db, () => db.prepare(
      'UPDATE chat_sessions SET runtime_status = ?, runtime_updated_at = ?, runtime_error = ? WHERE id = ?',
    ).run('running', now, '', sessionId));
    return true;
  });

  if (!acquireTx.immediate()) {
    return { acquired: false };
  }

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      if (releaseSessionLock(sessionId, lockId)) {
        setSessionRuntimeStatus(sessionId, 'idle');
      }
    } catch { /* best effort */ }
  };
  return { acquired: true, lockId, release };
}

/**
 * Create the real `dispatchReserved` callback for `POST /api/chat/shutdown/consume`.
 * Mirrors the P0 continuation safety gates from `src/app/api/chat/continue/route.ts`:
 * - acquires (or reuses pre-acquired) session lock and marks `runtime_status = 'running'` in the same transaction,
 * - re-checks shutdown gate and binding drift (`resolveBoundContinuationConfig`),
 * - checks missing tool-result projection safety,
 * - flips `claimed -> dispatched` atomically via `claims.dispatchClaim`,
 * - registers with `StreamRegistry` (`registerGeneration: false`),
 * - converges orphan child & claim as `uncertain` if `registry.register` throws,
 * - starts `collectStreamResponse` with lock renewal and owner-checked cleanup.
 */
export function createAutoResumeDispatcher(
  db: Database.Database,
): NonNullable<InternalAutoResumeContext['dispatchReserved']> {
  return async ({ claim, childGenerationId, holderLockId }) => {
    const sessionId = claim.session_id;
    const parentGenerationId = claim.parent_generation_id;

    if (isShutdownBlocked()) {
      return { started: false, error: 'SHUTDOWN_IN_PROGRESS' };
    }

    const session = db.prepare(`SELECT id, title, sdk_session_id, status, provider_id, model,
      model_selection_id, effort, agent_id FROM chat_sessions WHERE id = ?`)
      .get(sessionId) as {
        id: string;
        title: string | null;
        sdk_session_id: string | null;
        status: string;
        provider_id: string | null;
        model: string | null;
        model_selection_id: string | null;
        effort: string | null;
        agent_id: string | null;
      } | undefined;
    if (!session || session.status !== 'active') {
      return { started: false, error: 'SESSION_FORBIDDEN' };
    }

    let lockId: string;
    let releaseLock: () => void;
    let lockHeld = true;
    if (holderLockId) {
      lockId = holderLockId;
      releaseLock = () => {
        if (!lockHeld) return;
        lockHeld = false;
        try {
          if (releaseSessionLock(sessionId, lockId)) {
            setSessionRuntimeStatus(sessionId, 'idle');
          }
        } catch { /* best effort */ }
      };
    } else {
      const acquired = acquireAutoResumeSessionLock(db, sessionId);
      if (!acquired.acquired || !acquired.lockId || !acquired.release) {
        return { started: false, error: 'SESSION_LOCKED' };
      }
      lockId = acquired.lockId;
      releaseLock = () => {
        if (!lockHeld) return;
        lockHeld = false;
        acquired.release!();
      };
    }

    let streamStarted = false;

    try {
      if (isShutdownBlocked()) {
        releaseLock();
        return { started: false, error: 'SHUTDOWN_IN_PROGRESS' };
      }

      const childRow = readGenerationRow(db, sessionId, childGenerationId);
      if (!childRow) {
        releaseLock();
        return { started: false, error: 'CONTINUE_CHILD_MISSING' };
      }

      const boundAfter = resolveBoundContinuationConfig(db, sessionId, childRow);
      if (!boundAfter.ok) {
        releaseLock();
        return { started: false, error: boundAfter.code };
      }
      const bound = boundAfter.config;

      // Reject continuation if effective context has an unsafe side-effect tool call.
      const effectiveMessages = readEffectiveContextMessages(db, sessionId);
      try {
        assertToolResultProjectionSafe(effectiveMessages);
      } catch (err) {
        releaseLock();
        return { started: false, error: err instanceof Error ? err.message : 'TOOL_PROJECTION_UNSAFE' };
      }

      const claims = new ContinueClaimStore(db);
      const dispatch = claims.dispatchClaim({
        sessionId,
        parentGenerationId,
        holderLockId: lockId,
      });
      if (!dispatch.dispatched) {
        releaseLock();
        return { started: false, error: dispatch.blockCode ?? 'CONTINUE_NOT_DISPATCHABLE' };
      }

      let collectorStream: ReadableStream<AgentRuntimeEvent>;
      let generation: { generationId: string; terminalObserved: Promise<number> };

      // Wrap the ENTIRE post-CAS window (through `registry.register` returning)
      // so any failure — including `holder_lock_id` update or proof lookup —
      // converges the orphan child, marks claim `uncertain`, releases the lock
      // (restoring `idle` as owner), and never reports `consumed`.
      try {
        const ownerAfter = resolveOwnerPromptProof(db, sessionId, parentGenerationId)
          ?? (claim.owner_prompt_id
            ? { ownerPromptId: claim.owner_prompt_id, recordId: '', messageId: '' }
            : null);
        const ownerPromptId = ownerAfter?.ownerPromptId ?? claim.owner_prompt_id ?? parentGenerationId;
        const finalReminder = [
          `Internal continuation of interrupted task (owner_prompt_id=${ownerPromptId}; parent_generation_id=${parentGenerationId}; continuation_generation_id=${childGenerationId}).`,
          'Resume the original task from durable conversation history without treating this instruction as a new user message.',
          'Missing tool results in the request context are interrupted/unknown: never assume they succeeded.',
          'Never repeat or replay a potentially side-effecting external tool whose result is unknown; ask the user to verify manually.',
        ].join(' ');
        const effectivePrompt = ownerAfter?.ownerPromptId
          ? `Continue the interrupted task using owner prompt ${ownerAfter.ownerPromptId} on the current effective branch. Do not repeat already committed tool side effects.`
          : `Continue the interrupted task ${parentGenerationId} on the current effective branch. Do not repeat already committed tool side effects.`;

        db.prepare('UPDATE stream_generations SET holder_lock_id = COALESCE(holder_lock_id, ?) WHERE session_id = ? AND generation_id = ?')
          .run(lockId, sessionId, childGenerationId);

        const registry = getStreamRegistry();
        const store = new StreamGenerationStore(db);
        const registered = registry.register(
          sessionId,
          (abortController, generationId) => streamChat({
            prompt: effectivePrompt,
            sessionId,
            generationId,
            sdkSessionId: session.sdk_session_id || undefined,
            model: bound.model,
            modelSelectionId: bound.modelSelectionId,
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
            chainId: claim.chain_id ?? undefined,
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
      } catch {
        // `dispatchClaim` already flipped `claimed -> dispatched`: converge the
        // child orphan and mark claim `uncertain` for manual inspection instead
        // of leaving a `running` child or marking the batch item `consumed`.
        const now = Date.now();
        try {
          db.transaction(() => {
            db.prepare(`UPDATE session_continue_claims
              SET status = 'uncertain', reject_reason = 'dispatch_register_failed', updated_at = ?
              WHERE session_id = ? AND parent_generation_id = ? AND child_generation_id = ?
                AND status = 'dispatched'`)
              .run(now, sessionId, parentGenerationId, childGenerationId);
            db.prepare(`UPDATE stream_generations
              SET interrupted_at = ?, business_outcome = 'interrupted', continuable = 0
              WHERE session_id = ? AND generation_id = ? AND business_outcome = 'running'`)
              .run(now, sessionId, childGenerationId);
            db.prepare('UPDATE stream_session_revisions SET active_generation_id = NULL, revision = revision + 1 WHERE session_id = ? AND active_generation_id = ? AND revision < ?')
              .run(sessionId, childGenerationId, Number.MAX_SAFE_INTEGER);
          }).immediate();
        } catch { /* best effort */ }
        releaseLock();
        return { started: false, error: 'DISPATCH_UNCERTAIN' };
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
        },
        generation,
      );

      return { started: true };
    } finally {
      if (!streamStarted && lockHeld) {
        releaseLock();
      }
    }
  };
}
