import { NextRequest, NextResponse } from 'next/server';
import { prepareSkillQuery } from '@/lib/skill-resolver';
import { streamChat } from '@/lib/agent-client';
import { expireTerminalSdkTasks, getSession, updateSessionModel, updateSessionProvider, updateSessionProviderId, getSetting, renewSessionLock, releaseSessionLock, setSessionRuntimeStatus } from '@/lib/db';
import { createRuntimeCallbacks } from './_runtime-callbacks';
import { resolveProvider as resolveProviderUnified } from '@/lib/provider-resolver';
import { getStreamRegistry } from '@/lib/stream-registry';
import { notifySessionStart } from '@/lib/telegram-bot';
import type { AgentStreamOptions } from '@/types';
import { validateChatRequestAsync, releaseResources } from './_request-validator';
import { processFileAttachments, resolveStreamFiles } from './_file-attachments';
import { collectStreamResponse } from './_stream-collector';
import { getDb, StreamGenerationStore } from '@/lib/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  let activeSessionId: string | undefined;
  let activeLockId: string | undefined;

  try {
    const validation = await validateChatRequestAsync(request);
    if ('error' in validation) return validation.error;

    const { sessionId, body, session, lockId } = validation;
    activeSessionId = sessionId;
    activeLockId = lockId;

    const workingDirectory = session.sdk_cwd || session.working_directory || session.workspace_directory || undefined;
    const prepared = body.skillName && body.skillSourceId
      ? await prepareSkillQuery(workingDirectory, session.agent_id || undefined, body.skillName, body.skillSourceId)
      : undefined;
    if ((body.skillName || body.skillSourceId) && !prepared) {
      releaseResources(sessionId, lockId);
      return NextResponse.json({ code: 'SKILL_CHANGED' }, { status: 409 });
    }
    expireTerminalSdkTasks(sessionId);

    const { content, model, files, toolTimeout, provider_id, userPromptAppend, autoTrigger, thinking, effort, enableFileCheckpointing, displayOverride } = body;
    const effectiveThinking = thinking ?? { type: 'adaptive' };

    const telegramNotifyOpts = {
      sessionId,
      sessionTitle: session.title !== 'New Chat' ? session.title : content.slice(0, 50),
      workingDirectory: session.working_directory,
    };
    notifySessionStart(telegramNotifyOpts).catch(() => { });

    const { fileMeta, promptContent, savedContent } = processFileAttachments(content, displayOverride, files, session,
      prepared ? { skillName: body.skillName!, skillSourceId: body.skillSourceId! } : undefined);
    const { clientMessageId } = body;
    const input = !autoTrigger && typeof clientMessageId === 'string' && /^temp-[a-f0-9-]{36}$/.test(clientMessageId)
      ? { clientMessageId, content: savedContent, hasAttachments: !!fileMeta?.length } : undefined;

    const effectiveModel = model || session.model || getSetting('default_model') || undefined;
    if (effectiveModel && effectiveModel !== session.model) {
      updateSessionModel(sessionId, effectiveModel);
    }

    const effectiveProviderId = provider_id || session.provider_id || '';
    const resolved = resolveProviderUnified({
      providerId: effectiveProviderId || undefined,
      sessionProviderId: session.provider_id || undefined,
      model: model || undefined,
      sessionModel: session.model || undefined,
    });
    const resolvedProvider = resolved.provider;

    const providerName = resolvedProvider?.name || '';
    if (providerName !== (session.provider_name || '')) {
      updateSessionProvider(sessionId, providerName);
    }
    const actualProviderId = resolvedProvider?.id || '';
    if (actualProviderId && actualProviderId !== (session.provider_id || '')) {
      updateSessionProviderId(sessionId, actualProviderId);
    }

    const fileAttachments = resolveStreamFiles(files, fileMeta);

    let finalSystemPrompt = '';
    try {
      const { buildCliToolsContext } = await import('@/lib/cli-tools-context');
      const cliToolsCtx = await buildCliToolsContext();
      finalSystemPrompt = (cliToolsCtx || '');
    } catch { /* CLI tools context injection failed — don't block chat */ }

    // Steering/skill guidance applies to this request; it is not authored user
    // content. Keeping it out of the transcript also preserves the pending echo.
    if (userPromptAppend) {
      finalSystemPrompt = [finalSystemPrompt, userPromptAppend].filter(Boolean).join('\n\n');
    }

    const registry = getStreamRegistry();

    // Register the agent stream with the registry. The registry creates and
    // owns the AbortController — renderer disconnect does NOT abort the agent.
    // The registry tees the agent stream internally and returns a collector
    // branch that route.ts uses for DB persistence.
    const { collectorStream, generation } = registry.register(
      sessionId,
      (abortController, generationId) => streamChat({
        prompt: promptContent,
        sessionId,
        generationId,
        sdkSessionId: session.sdk_session_id || undefined,
        model: resolved.model || effectiveModel,
        modelSelectionId: session.model_selection_id || undefined,
        appendSystemPrompt: finalSystemPrompt,
        workingDirectory,
        abortController,
        permissionMode: 'acceptEdits',
        files: fileAttachments,
        toolTimeoutSeconds: toolTimeout || 300,
        provider: resolvedProvider,
        providerId: effectiveProviderId || undefined,
        sessionProviderId: session.provider_id || undefined,
        getPermissionProfile: () => (getSession(sessionId)?.permission_profile as 'default' | 'relaxed' | 'full_access') || 'default',
        thinking: effectiveThinking as AgentStreamOptions['thinking'],
        effort: effort as AgentStreamOptions['effort'],
        enableFileCheckpointing: enableFileCheckpointing ?? true,
        autoTrigger: !!autoTrigger,
        agentId: session.agent_id || undefined,
        ...createRuntimeCallbacks(sessionId),
      }, prepared),
      {
        sdkSessionId: session.sdk_session_id || '',
        lifecycle: new StreamGenerationStore(getDb()),
        input,
        originKind: autoTrigger ? 'cron' : 'interactive',
      },
    );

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
    };

    collectStreamResponse(collectorStream, sessionId, telegramNotifyOpts, onCollectorComplete, generation);

    return NextResponse.json({ sessionId, started: true });
  } catch (error) {
    if (activeSessionId && activeLockId) {
      releaseResources(activeSessionId, activeLockId, error instanceof Error ? error.message : 'Unknown error');
    }

    const message = error instanceof Error ? error.message : 'Internal server error';
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
