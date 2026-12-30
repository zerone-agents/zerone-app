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
import { acquireSessionLock } from './db/locks';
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
 * Create the real `dispatchReserved` callback for `POST /api/chat/shutdown/consume`.
 * Mirrors the P0 continuation safety gates from `src/app/api/chat/continue/route.ts`:
 * - acquires session lock,
 * - re-checks shutdown gate and binding drift (`resolveBoundContinuationConfig`),
 * - checks missing tool-result projection safety,
 * - flips `claimed -> dispatched` atomically via `claims.dispatchClaim`,
 * - registers with `StreamRegistry` (`registerGeneration: false`),
 * - starts `collectStreamResponse` with lock renewal and cleanup.
 */
export function createAutoResumeDispatcher(
  db: Database.Database,
): NonNullable<InternalAutoResumeContext['dispatchReserved']> {
  return async ({ claim, childGenerationId }) => {
    const sessionId = claim.session_id;
    const parentGenerationId = claim.parent_generation_id;
    const lockId = `auto-resume-${randomUUID()}`;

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

    if (!acquireSessionLock(sessionId, lockId, 'continue')) {
      return { started: false, error: 'SESSION_LOCKED' };
    }

    let lockHeld = true;
    let streamStarted = false;
    const releaseLock = () => {
      if (!lockHeld) return;
      lockHeld = false;
      try { releaseSessionLock(sessionId, lockId); } catch { /* best effort */ }
    };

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
        // `dispatchClaim` already flipped `claimed -> dispatched`: report
        // uncertain so the claim is preserved for inspection instead of replayed.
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
          try { setSessionRuntimeStatus(sessionId, 'idle'); } catch { /* best effort */ }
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
