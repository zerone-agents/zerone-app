import { NextRequest, NextResponse } from 'next/server';
import { prepareSkillQuery, resolveSkillSnapshot, type PreparedSkillQuery } from '@/lib/skill-resolver';
import { computePreparedSkillDigest, resolveSkillSubagentIds } from '@/lib/agent-client/skill-binding-digest';
import { resolveWorkingDirectory } from '@/lib/working-directory';
import { streamChat } from '@/lib/agent-client';
import { expireTerminalSdkTasks, getSession, getSetting, renewSessionLock, releaseSessionLock, setSessionRuntimeStatus } from '@/lib/db';
import { createRuntimeCallbacks } from './_runtime-callbacks';
import { resolveProvider as resolveProviderUnified } from '@/lib/provider-resolver';
import { getStreamRegistry } from '@/lib/stream-registry';
import { notifySessionStart } from '@/lib/telegram-bot';
import type { AgentStreamOptions, AgentRuntimeEvent } from '@/types';
import { validateChatRequestAsync, releaseResources } from './_request-validator';
import { processFileAttachments, resolveStreamFiles, commitStagedAttachments, cleanupStagedAttachments, type ProcessedFileResult } from './_file-attachments';
import { collectStreamResponse } from './_stream-collector';
import { getDb, StreamGenerationStore, isCronClaimCurrent, reconcileCronExecutionOutcome } from '@/lib/db';
import { currentOwnerAccountId } from '@/lib/cron/owner-context';
import { wakeOwnerCronTasks } from '@/lib/cron/owner-wake';
import { ContinueClaimStore } from '@/lib/db/continue-claims';
import { randomUUID } from 'node:crypto';
import { resolveAgentRuntimeSnapshot } from '@/lib/agent-runtime-snapshot';
import { captureProviderBindingSnapshot } from '@/lib/continuation-config';
import { isShutdownBlocked } from '@/lib/shutdown-gate';
import { CRON_MODEL_UNAVAILABLE } from '@/lib/cron/model-selection';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  let activeSessionId: string | undefined;
  let activeLockId: string | undefined;
  let preparationSessionId: string | undefined;
  let preparationId: string | undefined;
  let stagedAttachments: ProcessedFileResult | undefined;
  let rollbackCommittedAttachments: (() => void) | undefined;

  try {
    if (isShutdownBlocked()) {
      return NextResponse.json({
        error: 'Application shutdown is in progress',
        code: 'SHUTDOWN_IN_PROGRESS',
        started: false,
        retryable: true,
      }, { status: 503 });
    }
    const validation = await validateChatRequestAsync(request);
    if ('error' in validation) return validation.error;

    const { sessionId, body, session, lockId, preparationId: lockedPreparationId } = validation;
    activeSessionId = sessionId;
    activeLockId = lockId;

    const prepClaims = new ContinueClaimStore(getDb());
    preparationSessionId = sessionId;
    preparationId = lockedPreparationId ?? `chat-prep-${randomUUID()}`;
    // The real validator already inserted lock + preparation in one transaction;
    // beginPreparation is idempotent and remains the test/legacy hook point.
    prepClaims.beginPreparation(sessionId, prepClaims.getLatestGenerationId(sessionId) ?? '', preparationId);
    const stopPreparationResponse = () => NextResponse.json({
      error: 'Chat send was stopped before start; no model call or tool execution occurred',
      code: 'CHAT_STOPPED_BEFORE_START',
      started: false,
      stopped: true,
      manualVerificationRequired: false,
    }, { status: 409 });
    const isPreparationStopped = () => prepClaims.isPreparationStopped(sessionId, preparationId!);
    const queueItemId = typeof body.queueItemId === 'string' && body.queueItemId.trim().length > 0 && body.queueItemId.length <= 200
      ? body.queueItemId : undefined;
    const duplicateSteerResponse = (deliveredGenerationId: string | null) => NextResponse.json({
      sessionId,
      started: true,
      duplicate: true,
      alreadyDelivered: true,
      queueItemId,
      generationId: deliveredGenerationId,
      deliveredGenerationId,
    }, { status: 200 });
    const withdrawnSteerResponse = () => NextResponse.json({
      error: 'Queued message was withdrawn before delivery; no model call or tool execution occurred',
      code: 'STEER_WITHDRAWN',
      started: false,
      withdrawn: true,
      retryable: false,
    }, { status: 409 });

    if (isPreparationStopped()) {
      releaseResources(sessionId, lockId, 'Stopped before start');
      return stopPreparationResponse();
    }
    if (isShutdownBlocked()) {
      releaseResources(sessionId, lockId, 'Shutdown in progress');
      return NextResponse.json({
        error: 'Application shutdown is in progress',
        code: 'SHUTDOWN_IN_PROGRESS',
        started: false,
        retryable: true,
      }, { status: 503 });
    }

    // Terminal delivered/withdrawn steer replays must be answered BEFORE any
    // attachment write, title/session model/provider mutation or prompt work.
    // The registration transaction still re-verifies this atomically.
    // A steer-prompted queue send whose durable steer row was never recorded
    // is a late/ambiguous steer, not an ordinary FIFO item. Refuse before
    // attachment/model/settings side effects (FIFO items have no steer prompt).
    const looksLikeSteer = typeof body.userPromptAppend === 'string'
      && body.userPromptAppend.includes('The following message is supplemental information from the user.');
    const terminalSteerResponse = (): NextResponse | null => {
      if (!queueItemId) return null;
      const existingSteer = prepClaims.getPendingSteer(sessionId, queueItemId);
      if (existingSteer?.state === 'delivered') {
        releaseResources(sessionId, lockId);
        return duplicateSteerResponse(existingSteer.delivered_generation_id ?? null);
      }
      if (existingSteer?.state === 'withdrawn' || (!existingSteer && looksLikeSteer)) {
        releaseResources(sessionId, lockId);
        return withdrawnSteerResponse();
      }
      return null;
    };
    const earlyTerminalSteer = terminalSteerResponse();
    if (earlyTerminalSteer) return earlyTerminalSteer;

    const cronExec = body.cronExecution && typeof body.cronExecution.executionId === 'string'
      && typeof body.cronExecution.taskId === 'string'
      && typeof body.cronExecution.claimEpoch === 'number'
      && typeof body.cronExecution.clientMessageId === 'string'
      ? body.cronExecution : undefined;
    if (cronExec && !isCronClaimCurrent(cronExec.executionId, sessionId, cronExec.claimEpoch)) {
      releaseResources(sessionId, lockId, 'Cron execution claim is no longer active');
      return NextResponse.json({ error: 'Cron execution claim is no longer active', code: 'CRON_CLAIM_REVOKED', started: false }, { status: 409 });
    }
    if (cronExec) {
      const accountRow = getDb().prepare(`SELECT t.owner_account_id AS ownerAccountId
        FROM cron_executions e JOIN cron_tasks t ON t.id = e.cron_task_id WHERE e.id = ?`)
        .get(cronExec.executionId) as { ownerAccountId: string | null } | undefined;
      const currentAccount = currentOwnerAccountId();
      if (!currentAccount || !accountRow?.ownerAccountId || accountRow.ownerAccountId !== currentAccount) {
        releaseResources(sessionId, lockId, 'Owning account changed before Cron registration');
        return NextResponse.json({ error: 'Owning account changed before Cron registration', code: 'CRON_ACCOUNT_CHANGED', started: false }, { status: 409 });
      }
    }

    const workingDirectory = session.sdk_cwd || session.working_directory || session.workspace_directory || undefined;
    let prepared: PreparedSkillQuery | undefined = body.skillName && body.skillSourceId
      ? await prepareSkillQuery(workingDirectory, session.agent_id || undefined, body.skillName, body.skillSourceId)
      : undefined;
    if ((body.skillName || body.skillSourceId) && !prepared) {
      releaseResources(sessionId, lockId);
      return NextResponse.json({ code: 'SKILL_CHANGED' }, { status: 409 });
    }
    if (isPreparationStopped()) {
      releaseResources(sessionId, lockId, 'Stopped before start');
      return stopPreparationResponse();
    }
    if (isShutdownBlocked()) {
      releaseResources(sessionId, lockId, 'Shutdown in progress');
      return NextResponse.json({
        error: 'Application shutdown is in progress',
        code: 'SHUTDOWN_IN_PROGRESS',
        started: false,
        retryable: true,
      }, { status: 503 });
    }
    expireTerminalSdkTasks(sessionId);

    const { content, model, files, toolTimeout, provider_id, model_selection_id, userPromptAppend, autoTrigger, thinking, effort, enableFileCheckpointing, displayOverride } = body;
    const effectiveThinking = thinking ?? { type: 'adaptive' };

    const telegramNotifyOpts = {
      sessionId,
      sessionTitle: session.title !== 'New Chat' ? session.title : content.slice(0, 50),
      workingDirectory: session.working_directory,
    };

    const attachmentStorageFailedResponse = (error: unknown) => {
      // Persist only a path-free summary; keep the original filesystem error in
      // local server diagnostics. The client renders bilingual copy from code.
      console.error('[chat] Attachment storage failed:', error);
      releaseResources(sessionId, lockId, 'Attachment storage failed');
      return NextResponse.json({
        error: 'Attachment storage failed',
        code: 'ATTACHMENT_STORAGE_FAILED',
        started: false,
        retryable: true,
      }, { status: 500 });
    };

    let processedAttachments: ProcessedFileResult;
    try {
      processedAttachments = processFileAttachments(content, displayOverride, files, session,
        prepared ? { skillName: body.skillName!, skillSourceId: body.skillSourceId! } : undefined,
        { stageUploads: true, deferTitleUpdate: true });
    } catch (error) {
      return attachmentStorageFailedResponse(error);
    }
    stagedAttachments = processedAttachments;
    const { clientMessageId } = body;
    let input: { clientMessageId: string; content: string; hasAttachments: boolean } | undefined;

    const effectiveModel = model || session.model || getSetting('default_model') || undefined;
    const isIndependentCronRun = body.cronRun === true;
    const isCronRequest = isIndependentCronRun || Boolean(cronExec);

    const effectiveProviderId = provider_id || session.provider_id || '';
    const requestedProviderId = typeof provider_id === 'string' && provider_id.trim()
      ? provider_id.trim()
      : (isCronRequest ? (session.provider_id || '').trim() : '');
    const requestedModel = typeof model === 'string' && model.trim()
      ? model.trim()
      : (isCronRequest ? (session.model || '').trim() : '');
    const cronModelUnavailableResponse = (diagnostic: string, actualProviderId = '', actualModel = '') => {
      releaseResources(sessionId, lockId, diagnostic);
      return NextResponse.json({
        error: diagnostic,
        code: CRON_MODEL_UNAVAILABLE,
        started: false,
        retryable: false,
        requested: {
          providerId: requestedProviderId || null,
          model: requestedModel || null,
          modelSelectionId: typeof model_selection_id === 'string' && model_selection_id.trim()
            ? model_selection_id.trim() : null,
        },
        resolved: {
          providerId: actualProviderId || null,
          model: actualModel || null,
        },
      }, { status: 409 });
    };
    let resolved: ReturnType<typeof resolveProviderUnified>;
    try {
      resolved = resolveProviderUnified({
        providerId: effectiveProviderId || undefined,
        sessionProviderId: session.provider_id || undefined,
        model: model || undefined,
        sessionModel: session.model || undefined,
        ...(isCronRequest ? { preserveInvalidGlobalDefault: true } : {}),
      });
    } catch (error) {
      if (isCronRequest) {
        const detail = error instanceof Error ? error.message : String(error);
        return cronModelUnavailableResponse(
          `Cron model resolution failed for ${requestedProviderId || '<missing>'}/${requestedModel || '<missing>'}: ${detail}`,
        );
      }
      throw error;
    }
    const resolvedProvider = resolved.provider;
    // Freeze the actual model (including provider default when omitted) and
    // the non-sensitive provider/expert resolution snapshot before any await.
    const actualModel = resolved.model || effectiveModel || undefined;
    const providerName = resolvedProvider?.name || '';
    const actualProviderId = resolvedProvider?.id || '';
    if (isCronRequest) {
      const targetProviderMatches = Boolean(requestedProviderId)
        && resolvedProvider?.id === requestedProviderId
        && actualProviderId === requestedProviderId;
      const targetModelMatches = Boolean(requestedModel)
        && actualModel === requestedModel
        && resolved.availableModels.some((candidate) => candidate.modelId === requestedModel);
      if (!targetProviderMatches || !targetModelMatches) {
        const diagnostic = `Cron model target ${requestedProviderId || '<missing>'}/${requestedModel || '<missing>'} is unavailable in the current provider catalog (resolved ${actualProviderId || '<none>'}/${actualModel || '<none>'})`;
        return cronModelUnavailableResponse(diagnostic, actualProviderId, actualModel || '');
      }
    }
    const requestedSelectionId = typeof model_selection_id === 'string' ? model_selection_id.trim() : '';
    // Only Cron executions may carry the execution-start selection
    // identity. Ordinary chat always stays on the session's stored selection so
    // streamChat, generation binding and chat_sessions remain identical.
    const effectiveModelSelectionId = isCronRequest && requestedSelectionId
      ? requestedSelectionId
      : (session.model_selection_id || '');
    const sessionUpdates: { model?: string; providerName?: string; providerId?: string; title?: string } = {};
    // Cron runs keep the owning session's model, provider and title untouched.
    if (!cronExec) {
      if (actualModel && actualModel !== session.model) sessionUpdates.model = actualModel;
      if (providerName !== (session.provider_name || '')) sessionUpdates.providerName = providerName;
      if (actualProviderId && actualProviderId !== (session.provider_id || '')) sessionUpdates.providerId = actualProviderId;
      if (processedAttachments.pendingTitle) sessionUpdates.title = processedAttachments.pendingTitle;
    }
    const db = getDb();
    const providerBindingSnapshot = captureProviderBindingSnapshot(db, resolvedProvider);
    const agentSnapshot = session.agent_id
      ? resolveAgentRuntimeSnapshot(db, session.agent_id)
      : { runtimeConfig: undefined, bindingSnapshot: null };
    const frozenAgentConfig = agentSnapshot.runtimeConfig;
    const agentBindingSnapshot = agentSnapshot.bindingSnapshot;
    const agentId = session.agent_id || undefined;
    const skillSubagentIds = resolveSkillSubagentIds(frozenAgentConfig, agentId);
    if (!prepared) {
      const directory = resolveWorkingDirectory([{ path: workingDirectory, source: 'requested' }]);
      const skillSnapshot = await resolveSkillSnapshot({
        cwd: directory.path,
        agentIds: [agentId, ...skillSubagentIds],
        purpose: 'query',
      });
      prepared = {
        directory,
        inventory: skillSnapshot.inventory,
        main: skillSnapshot.resolveAgent(agentId),
        resolveAgent: skillSnapshot.resolveAgent,
      };
    }
    // Freeze the exact skill resolution snapshot before registration so A's
    // digest, SDK binding and first outbound all observe the same skill set.
    const boundSkillDigest = computePreparedSkillDigest(prepared, agentId, frozenAgentConfig);

    let fileAttachments: ReturnType<typeof resolveStreamFiles> | undefined;

    let finalSystemPrompt = '';
    try {
      const { buildCliToolsContext } = await import('@/lib/cli-tools-context');
      const cliToolsCtx = await buildCliToolsContext();
      finalSystemPrompt = (cliToolsCtx || '');
    } catch { /* CLI tools context injection failed — don't block chat */ }

    if (isPreparationStopped()) {
      releaseResources(sessionId, lockId, 'Stopped before start');
      return stopPreparationResponse();
    }
    if (isShutdownBlocked()) {
      releaseResources(sessionId, lockId, 'Shutdown in progress');
      return NextResponse.json({
        error: 'Application shutdown is in progress',
        code: 'SHUTDOWN_IN_PROGRESS',
        started: false,
        retryable: true,
      }, { status: 503 });
    }
    const lateTerminalSteer = terminalSteerResponse();
    if (lateTerminalSteer) return lateTerminalSteer;

    // Steering/skill guidance applies to this request; it is not authored user
    // content. Keeping it out of the transcript also preserves the pending echo.
    if (userPromptAppend) {
      finalSystemPrompt = [finalSystemPrompt, userPromptAppend].filter(Boolean).join('\n\n');
    }

    // Move staged bytes into the official uploads directory BEFORE the
    // registration/delivery transaction. Any storage failure leaves the
    // pending queue item retryable, never marks it delivered, and cleans all
    // partial output; a rejected registration rolls back these moves too.
    // Read promptContent/savedContent and construct input only AFTER promotion
    // settles fileMeta paths (EEXIST retries can move a file to a fresh name).
    try {
      rollbackCommittedAttachments = commitStagedAttachments(processedAttachments);
      const promotedMeta = processedAttachments.fileMeta;
      fileAttachments = resolveStreamFiles(files, promotedMeta);
      const inputClientId = cronExec ? cronExec.clientMessageId : clientMessageId;
      input = (cronExec || !autoTrigger) && typeof inputClientId === 'string' && /^temp-[a-f0-9-]{36}$/.test(inputClientId)
        ? { clientMessageId: inputClientId, content: processedAttachments.savedContent, hasAttachments: !!promotedMeta?.length }
        : undefined;
    } catch (error) {
      rollbackCommittedAttachments?.();
      rollbackCommittedAttachments = undefined;
      return attachmentStorageFailedResponse(error);
    }
    const { promptContent } = processedAttachments;

    const registry = getStreamRegistry();

    // Register the agent stream with the registry. The registry creates and
    // owns the AbortController — renderer disconnect does NOT abort the agent.
    // The registry tees the agent stream internally and returns a collector
    // branch that route.ts uses for DB persistence.
    let collectorStream: ReadableStream<AgentRuntimeEvent>;
    let generation: { generationId: string; terminalObserved: Promise<number> };
    try {
      const registered = registry.register(
        sessionId,
        (abortController, generationId) => streamChat({
          prompt: promptContent,
          sessionId,
          generationId,
          sdkSessionId: session.sdk_session_id || undefined,
          model: actualModel,
          modelSelectionId: effectiveModelSelectionId || undefined,
          appendSystemPrompt: finalSystemPrompt,
          workingDirectory,
          abortController,
          permissionMode: 'acceptEdits',
          files: fileAttachments,
          toolTimeoutSeconds: toolTimeout || 300,
          provider: resolvedProvider,
          providerId: effectiveProviderId || undefined,
          sessionProviderId: session.provider_id || undefined,
          frozenAgentConfig,
          getPermissionProfile: () => (getSession(sessionId)?.permission_profile as 'default' | 'relaxed' | 'full_access') || 'default',
          thinking: effectiveThinking as AgentStreamOptions['thinking'],
          effort: effort as AgentStreamOptions['effort'],
          enableFileCheckpointing: enableFileCheckpointing ?? true,
          autoTrigger: !!autoTrigger,
          ...(cronExec ? { cronOrigin: { executionId: cronExec.executionId, taskId: cronExec.taskId } }
            : body.cronRun === true ? { cronOrigin: { executionId: 'legacy-headless', taskId: '' } } : {}),
          agentId: session.agent_id || undefined,
          ...createRuntimeCallbacks(sessionId),
        }, prepared),
        {
          sdkSessionId: session.sdk_session_id || '',
          lifecycle: new StreamGenerationStore(db),
          input,
          originKind: (autoTrigger || cronExec) ? 'cron' : 'interactive',
          ...(cronExec ? { cronExecution: { executionId: cronExec.executionId, claimEpoch: cronExec.claimEpoch } } : {}),
          boundProviderId: actualProviderId || null,
          boundModel: actualModel ?? null,
          boundModelSelectionId: effectiveModelSelectionId || null,
          boundCwd: workingDirectory || null,
          boundAgentId: session.agent_id || null,
          boundProviderDigest: providerBindingSnapshot?.digest ?? null,
          boundAgentDigest: agentBindingSnapshot?.digest ?? null,
          boundSkillDigest,
          preparationId,
          queueItemId,
          sessionUpdates: Object.keys(sessionUpdates).length > 0 ? sessionUpdates : undefined,
        },
      );
      collectorStream = registered.collectorStream;
      generation = registered.generation;
    } catch (error) {
      rollbackCommittedAttachments?.();
      rollbackCommittedAttachments = undefined;
      const code = (error as { code?: string }).code;
      if (code === 'STEER_ALREADY_DELIVERED') {
        // Lost 200 response retry: the original delivery already owns the one
        // generation/execution. Return the original delivery identity without
        // starting another model/tool turn or writing input rows.
        releaseResources(sessionId, lockId);
        const deliveredGenerationId = (error as { deliveredGenerationId?: string | null }).deliveredGenerationId ?? null;
        return duplicateSteerResponse(deliveredGenerationId);
      }
      releaseResources(sessionId, lockId, error instanceof Error ? error.message : 'Registration failed');
      if (code === 'CRON_CLAIM_REVOKED') {
        releaseResources(sessionId, lockId, 'Cron execution claim is no longer active');
        return NextResponse.json({ error: 'Cron execution claim is no longer active', code, started: false }, { status: 409 });
      }
      if (code === 'CRON_ACCOUNT_CHANGED') {
        releaseResources(sessionId, lockId, 'Owning account changed before Cron registration');
        return NextResponse.json({ error: 'Owning account changed before Cron registration', code, started: false }, { status: 409 });
      }
      if (code === 'CHAT_STOPPED_BEFORE_START') {
        return stopPreparationResponse();
      }
      if (code === 'SHUTDOWN_IN_PROGRESS') {
        return NextResponse.json({
          error: 'Application shutdown is in progress',
          code: 'SHUTDOWN_IN_PROGRESS',
          started: false,
          retryable: true,
        }, { status: 503 });
      }
      if (code === 'STEER_WITHDRAWN') {
        return withdrawnSteerResponse();
      }
      if (code === 'BOUND_PROVIDER_CONFIG_CHANGED' || code === 'BOUND_AGENT_CONFIG_CHANGED') {
        return NextResponse.json({
          error: error instanceof Error ? error.message : 'Binding changed before registration',
          code,
          manualVerificationRequired: true,
        }, { status: 409 });
      }
      throw error;
    }

    rollbackCommittedAttachments = undefined;
    notifySessionStart(telegramNotifyOpts).catch(() => { });

    // DB collector consumes independently — agent keeps running even if the
    // renderer disconnects mid-stream. The lock is only released when the
    // collector finishes persistence (including retries). Renderer disconnect does NOT
    // release the lock so users cannot send a new message while the old agent
    // is still running; they must wait for resume or finalization.
    const lockRenewalInterval = setInterval(() => {
      try { renewSessionLock(sessionId, lockId, 600); } catch { /* best effort */ }
    }, 60_000);

    const onCollectorComplete = () => {
      clearInterval(lockRenewalInterval);
      releaseSessionLock(sessionId, lockId);
      setSessionRuntimeStatus(sessionId, 'idle');
      if (cronExec) {
        try { reconcileCronExecutionOutcome(cronExec.executionId); } catch { /* startup recovery also reconciles */ }
      }
      wakeOwnerCronTasks();
    };

    collectStreamResponse(collectorStream, sessionId, telegramNotifyOpts, onCollectorComplete, generation);

    return NextResponse.json({ sessionId, started: true, generationId: generation.generationId });
  } catch (error) {
    rollbackCommittedAttachments?.();
    rollbackCommittedAttachments = undefined;
    if (activeSessionId && activeLockId) {
      releaseResources(activeSessionId, activeLockId, error instanceof Error ? error.message : 'Unknown error');
    }

    const message = error instanceof Error ? error.message : 'Internal server error';
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  } finally {
    cleanupStagedAttachments(stagedAttachments);
    if (preparationSessionId && preparationId) {
      try { new ContinueClaimStore(getDb()).endPreparation(preparationSessionId, preparationId); } catch { /* best effort */ }
    }
  }
}
