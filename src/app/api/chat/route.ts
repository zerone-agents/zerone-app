import { NextRequest } from 'next/server';
import { streamChat } from '@/lib/agent-client';
import { getSession, updateSessionModel, updateSessionProvider, updateSessionProviderId, getSetting, renewSessionLock, releaseSessionLock, setSessionRuntimeStatus } from '@/lib/db';
import { setPendingCollect, deletePendingCollect } from '@/lib/pending-collects';
import { resolveProvider as resolveProviderUnified } from '@/lib/provider-resolver';
import { getStreamRegistry } from '@/lib/stream-registry';
import { notifySessionStart } from '@/lib/telegram-bot';
import type { AgentStreamOptions } from '@/types';
import { validateChatRequestAsync, releaseResources } from './_request-validator';
import { processFileAttachments, resolveStreamFiles } from './_file-attachments';
import { collectStreamResponse } from './_stream-collector';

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

    const { content, model, files, toolTimeout, provider_id, userPromptAppend, autoTrigger, thinking, effort, enableFileCheckpointing, displayOverride } = body;
    const effectiveThinking = thinking ?? { type: 'adaptive' };

    console.log('[chat API] content length:', content.length, 'first 200 chars:', content.slice(0, 200));
    console.log('[chat API] userPromptAppend:', userPromptAppend ? `${userPromptAppend.length} chars` : 'none');
    console.log('[chat API] thinking:', effectiveThinking);
    console.log('[chat API] effort:', effort);

    const telegramNotifyOpts = {
      sessionId,
      sessionTitle: session.title !== 'New Chat' ? session.title : content.slice(0, 50),
      workingDirectory: session.working_directory,
    };
    notifySessionStart(telegramNotifyOpts).catch(() => { });

    const { fileMeta, userMessageId } = processFileAttachments(content, displayOverride, files, session, autoTrigger);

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

    const extraDirs = session.extra_directories;
    if (Array.isArray(extraDirs) && extraDirs.length > 0) {
      const dirsList = extraDirs.map(d => `- ${d}`).join('\n');
      finalSystemPrompt += `\n\nAdditional working directories (accessible alongside the primary working directory):\n${dirsList}`;
    }

    let finalPrompt = content;
    if (userPromptAppend) {
      finalPrompt = userPromptAppend + '\n\n' + content;
    }

    const registry = getStreamRegistry();

    // Register the agent stream with the registry. The registry creates and
    // owns the AbortController — renderer disconnect does NOT abort the agent.
    // The registry tees the agent stream internally and returns a collector
    // branch that route.ts uses for DB persistence.
    const { collectorStream } = registry.register(
      sessionId,
      (abortController) => streamChat({
        prompt: finalPrompt,
        sessionId,
        sdkSessionId: session.sdk_session_id || undefined,
        model: resolved.model || effectiveModel,
        appendSystemPrompt: finalSystemPrompt,
        workingDirectory: session.sdk_cwd || session.working_directory || session.workspace_directory || undefined,
        abortController,
        permissionMode: 'acceptEdits',
        files: fileAttachments,
        toolTimeoutSeconds: toolTimeout || 300,
        provider: resolvedProvider,
        providerId: effectiveProviderId || undefined,
        sessionProviderId: session.provider_id || undefined,
        bypassPermissions: session.permission_profile === 'full_access',
        getPermissionProfile: () => (getSession(sessionId)?.permission_profile as 'default' | 'relaxed' | 'full_access') || 'default',
        thinking: effectiveThinking as AgentStreamOptions['thinking'],
        effort: effort as AgentStreamOptions['effort'],
        enableFileCheckpointing: enableFileCheckpointing ?? true,
        autoTrigger: !!autoTrigger,
        currentUserMessageId: userMessageId,
        agent: session.agent_id || undefined,
        agentId: session.agent_id || undefined,
        onRuntimeStatusChange: (status: string) => {
          try { setSessionRuntimeStatus(sessionId, status); } catch { /* best effort */ }
        },
      }),
      { sdkSessionId: session.sdk_session_id || '' },
    );

    // DB collector consumes independently — agent keeps running even if the
    // renderer disconnects mid-stream. The lock is released either when the
    // collector finishes or when the renderer disconnects (whichever comes
    // first), so a subsequent user message is not blocked by a stale lock.
    const lockRenewalInterval = setInterval(() => {
      try { renewSessionLock(sessionId, lockId, 600); } catch { /* best effort */ }
    }, 60_000);

    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      deletePendingCollect(sessionId);
      clearInterval(lockRenewalInterval);
      releaseSessionLock(sessionId, lockId);
      setSessionRuntimeStatus(sessionId, 'idle');
    };

    // Get the first subscriber SSE stream for this renderer. The returned
    // ReadableStream has a cancel() handler that only removes this subscriber
    // from the registry's fan-out — the agent keeps running.
    const sseStream = registry.subscribe(sessionId, { onCancel: cleanup });
    if (!sseStream) {
      throw new Error('Failed to subscribe to stream');
    }

    const collectPromise = collectStreamResponse(collectorStream, sessionId, telegramNotifyOpts, cleanup);
    setPendingCollect(sessionId, collectPromise);

    if (request.signal.aborted) {
      cleanup();
    } else {
      request.signal.addEventListener('abort', cleanup, { once: true });
    }

    // NOTE: request.signal (renderer disconnect) is intentionally NOT
    // forwarded to the agent. The ReadableStream returned by subscribe()
    // has a cancel() handler that only removes this subscriber from the
    // registry's fan-out list — the agent survives and the collector
    // continues persisting to the DB.
    return new Response(sseStream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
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
