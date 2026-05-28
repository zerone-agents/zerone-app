import { NextRequest } from 'next/server';
import { streamChat } from '@/lib/agent-client';
import { addMessage, getMessages, getSession, updateSessionTitle, updateSdkSessionId, updateSessionModel, updateSessionProvider, updateSessionProviderId, getSetting, acquireSessionLock, renewSessionLock, releaseSessionLock, setSessionRuntimeStatus, syncSdkTasks } from '@/lib/db';
import { wasSessionInterrupted } from '@/lib/conversation-registry';
import { setPendingCollect, deletePendingCollect } from '@/lib/pending-collects';
import { resolveProvider as resolveProviderUnified } from '@/lib/provider-resolver';
import { notifySessionStart, notifySessionComplete, notifySessionError } from '@/lib/telegram-bot';
import { getSdkResultErrorMessage, isSdkResultError } from '@/lib/error-classifier';
import type { SendMessageRequest, SSEEvent, MessageContentBlock, FileAttachment, AgentStreamOptions, TokenUsage } from '@/types';
import { normalizeAttachmentFilename } from '@/lib/file-utils';
import { persistFileToUploadsDir, readImageBase64 } from '@/lib/file-upload';
import { isPathInWorkspace } from '@/lib/permission-policy';
import crypto from 'crypto';
import fs from 'fs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  let activeSessionId: string | undefined;
  let activeLockId: string | undefined;

  try {
    const body: SendMessageRequest & { files?: FileAttachment[]; toolTimeout?: number; provider_id?: string; userPromptAppend?: string; autoTrigger?: boolean; thinking?: unknown; effort?: string; enableFileCheckpointing?: boolean; displayOverride?: string } = await request.json();
    const { session_id, content, model, files, toolTimeout, provider_id, userPromptAppend, autoTrigger, thinking, effort, enableFileCheckpointing, displayOverride } = body;

    console.log('[chat API] content length:', content.length, 'first 200 chars:', content.slice(0, 200));
    console.log('[chat API] userPromptAppend:', userPromptAppend ? `${userPromptAppend.length} chars` : 'none');
    const effectiveThinking = thinking ?? { type: 'adaptive' };
    console.log('[chat API] thinking:', effectiveThinking);
    console.log('[chat API] effort:', effort);


    if (!session_id || !content) {
      return new Response(JSON.stringify({ error: 'session_id and content are required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const session = getSession(session_id);
    if (!session) {
      return new Response(JSON.stringify({ error: 'Session not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    console.log('[chat API] session agent_id:', session.agent_id || 'NONE', 'model:', session.model, 'provider_id:', session.provider_id);

    // Acquire exclusive lock for this session to prevent concurrent requests
    const lockId = crypto.randomBytes(8).toString('hex');
    const lockAcquired = acquireSessionLock(session_id, lockId, `chat-${process.pid}`, 600);
    if (!lockAcquired) {
      return new Response(
        JSON.stringify({ error: 'Session is busy processing another request', code: 'SESSION_BUSY' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    }
    activeSessionId = session_id;
    activeLockId = lockId;
    setSessionRuntimeStatus(session_id, 'running');

    // Telegram notification: session started (fire-and-forget)
    const telegramNotifyOpts = {
      sessionId: session_id,
      sessionTitle: session.title !== 'New Chat' ? session.title : content.slice(0, 50),
      workingDirectory: session.working_directory,
    };
    notifySessionStart(telegramNotifyOpts).catch(() => { });

    // Save user message — persist file metadata so attachments survive page reload
    // Skip saving for autoTrigger messages (invisible system triggers for assistant hooks)
    // Use displayOverride for DB storage if provided (e.g. /skillName instead of expanded prompt)
    let savedContent = displayOverride || content;
    let fileMeta: Array<{ id: string; name: string; type: string; size: number; filePath: string }> | undefined;
    let userMessageId: string | undefined;
    if (!autoTrigger) {
      if (files && files.length > 0) {
        const workDir = session.working_directory || session.workspace_directory;
        fileMeta = files.map((f) => {
          const normalizedName = normalizeAttachmentFilename(f.name, f.type);
          if (
            f.sourcePath &&
            isPathInWorkspace(f.sourcePath, workDir) &&
            fs.existsSync(f.sourcePath)
          ) {
            const stat = fs.statSync(f.sourcePath);
            return {
              id: f.id,
              name: normalizedName,
              type: f.type,
              size: stat.size,
              filePath: f.sourcePath,
            };
          }
          if (f.data) {
            return persistFileToUploadsDir({ id: f.id, name: f.name, type: f.type, data: f.data }, workDir);
          }
          if (f.filePath && fs.existsSync(f.filePath)) {
            const stat = fs.statSync(f.filePath);
            return { id: f.id, name: normalizedName, type: f.type, size: stat.size, filePath: f.filePath };
          }
          return { id: f.id || `file-${Date.now()}`, name: normalizedName, type: f.type, size: f.size || 0, filePath: '' };
        });
        if (displayOverride) {
          try {
            const blocks = JSON.parse(displayOverride);
            if (Array.isArray(blocks)) {
              const textBlock = blocks.find((b: { type: string }) => b.type === 'text');
              if (textBlock && typeof textBlock.text === 'string') {
                const stripped = textBlock.text.replace(/^<!--files:.*?-->\n?/, '');
                textBlock.text = `<!--files:${JSON.stringify(fileMeta)}-->${stripped}`;
              }
              savedContent = JSON.stringify(blocks);
            }
          } catch {
            savedContent = `<!--files:${JSON.stringify(fileMeta)}-->${displayOverride}`;
          }
        } else {
          savedContent = `<!--files:${JSON.stringify(fileMeta)}-->${content}`;
        }
      }
      const userMsg = addMessage(session_id, 'user', savedContent);
      userMessageId = userMsg.id;

      // Auto-generate title from first message if still default
      if (session.title === 'New Chat') {
        const title = content.slice(0, 50) + (content.length > 50 ? '...' : '');
        updateSessionTitle(session_id, title);
      }
    }

    // Determine model: request override > session model > default setting
    const effectiveModel = model || session.model || getSetting('default_model') || undefined;

    // Persist model and provider to session so usage stats can group by model+provider.
    // This runs on every message but the DB writes are cheap (single UPDATE by PK).
    if (effectiveModel && effectiveModel !== session.model) {
      updateSessionModel(session_id, effectiveModel);
    }

    // Resolve provider via unified resolver (same logic for chat, bridge, onboarding, etc.)
    const effectiveProviderId = provider_id || session.provider_id || '';
    console.log('[chat API] Resolving provider:', {
      effectiveProviderId,
      sessionProviderId: session.provider_id,
      requestedModel: model,
      sessionModel: session.model,
    });
    const resolved = resolveProviderUnified({
      providerId: effectiveProviderId || undefined,
      sessionProviderId: session.provider_id || undefined,
      model: model || undefined,
      sessionModel: session.model || undefined,
    });
    console.log('[chat API] Resolved:', {
      hasProvider: !!resolved.provider,
      providerId: resolved.provider?.id,
      providerName: resolved.provider?.name,
      protocol: resolved.protocol,
      apiType: (resolved as { apiType?: string }).apiType,
      model: resolved.model,
      hasCredentials: resolved.hasCredentials,
    });
    const resolvedProvider = resolved.provider;

    const providerName = resolvedProvider?.name || '';
    if (providerName !== (session.provider_name || '')) {
      updateSessionProvider(session_id, providerName);
    }
    // Persist the ACTUALLY resolved provider ID to the session.
    // This auto-heals sessions that were pointing to deleted providers.
    const actualProviderId = resolvedProvider?.id || '';
    if (actualProviderId && actualProviderId !== (session.provider_id || '')) {
      updateSessionProviderId(session_id, actualProviderId);
    }

    // Desktop main chat always uses 'code' mode with acceptEdits permissions.
    // Bridge sessions may override mode via conversation-engine independently.
    const permissionMode = 'acceptEdits';

    const abortController = new AbortController();

    // Handle client disconnect
    request.signal.addEventListener('abort', () => {
      abortController.abort();
    });

    // Convert file attachments to the format expected by streamClaude.
    // Include filePath from the already-saved files so claude-client can
    // reference the on-disk copies instead of writing them again.
    const fileAttachments: FileAttachment[] | undefined = files && files.length > 0
      ? files.map((f, i) => {
        const meta = fileMeta?.find((m: { id: string }) => m.id === f.id);
        const resolvedFilePath = meta?.filePath;
        let resolvedData = f.data;
        if (resolvedFilePath && f.type.startsWith('image/') && !resolvedData) {
          resolvedData = readImageBase64(resolvedFilePath);
        }
        return {
          id: f.id || `file-${Date.now()}-${i}`,
          name: normalizeAttachmentFilename(f.name, f.type),
          type: f.type,
          size: f.size,
          data: (resolvedFilePath && !f.type.startsWith('image/')) ? '' : resolvedData,
          filePath: resolvedFilePath,
        };
      })
      : undefined;

    // Load session system prompt
    let finalSystemPrompt = '';

    // Inject available CLI tools context (best-effort, non-blocking)
    try {
      const { buildCliToolsContext } = await import('@/lib/cli-tools-context');
      const cliToolsCtx = await buildCliToolsContext();
      finalSystemPrompt = (cliToolsCtx || '');
    } catch {
      // CLI tools context injection failed — don't block chat
    }

    // Inject extra directories context
    const extraDirs = session.extra_directories;
    if (Array.isArray(extraDirs) && extraDirs.length > 0) {
      const dirsList = extraDirs.map(d => `- ${d}`).join('\n');
      const extraDirsPrompt = `\n\nAdditional working directories (accessible alongside the primary working directory):\n${dirsList}`;
      finalSystemPrompt += extraDirsPrompt;
    }

    // Append per-request instructions (e.g. skill injection) to the user prompt instead of system prompt
    let finalPrompt = content;
    if (userPromptAppend) {
      finalPrompt = userPromptAppend + '\n\n' + content;
    }

    // Load recent conversation history from DB as fallback context.
    // This is used when SDK session resume is unavailable or fails,
    // so the model still has conversation context.
    const { messages: recentMsgs } = getMessages(session_id, { limit: 50 });
    // Exclude the user message we just saved (last in the list) — it's already the prompt
    const historyMsgs = recentMsgs.slice(0, -1).map(m => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    }));

    // Stream Claude response, using SDK session ID for resume if available
    console.log('[chat API] streamClaude params:', {
      promptLength: finalPrompt.length,
      promptFirstFull: finalPrompt,
      sdkSessionId: session.sdk_session_id || 'none',
      appendSystemPromptLength: finalSystemPrompt?.length || 0,
      appendSystemPromptFull: finalSystemPrompt, // Print full system prompt
    });
    const stream = streamChat({
      prompt: finalPrompt,
      sessionId: session_id,
      sdkSessionId: session.sdk_session_id || undefined,
      model: resolved.model || effectiveModel,
      appendSystemPrompt: finalSystemPrompt,
      workingDirectory: session.sdk_cwd || session.working_directory || session.workspace_directory || undefined,
      abortController,
      permissionMode,
      files: fileAttachments,
      toolTimeoutSeconds: toolTimeout || 300,
      provider: resolvedProvider,
      providerId: effectiveProviderId || undefined,
      sessionProviderId: session.provider_id || undefined,
      conversationHistory: historyMsgs,
      bypassPermissions: session.permission_profile === 'full_access',
      getPermissionProfile: () => (getSession(session_id)?.permission_profile as 'default' | 'relaxed' | 'full_access') || 'default',
      thinking: effectiveThinking as AgentStreamOptions['thinking'],
      effort: effort as AgentStreamOptions['effort'],
      enableFileCheckpointing: enableFileCheckpointing ?? true,
      autoTrigger: !!autoTrigger,
      currentUserMessageId: userMessageId,
      agent: session.agent_id || undefined,
      agentId: session.agent_id || undefined,
      onRuntimeStatusChange: (status: string) => {
        try { setSessionRuntimeStatus(session_id, status); } catch { /* best effort */ }
      },
    });

    // Tee the stream: one for client, one for collecting the response
    const [streamForClient, streamForCollect] = stream.tee();

    // Periodically renew the session lock so long-running tasks don't expire
    const lockRenewalInterval = setInterval(() => {
      try { renewSessionLock(session_id, lockId, 600); } catch { /* best effort */ }
    }, 60_000);

    // Save assistant message in background, with cleanup callback to release lock
    const collectPromise = collectStreamResponse(streamForCollect, session_id, telegramNotifyOpts, () => {
      deletePendingCollect(session_id);
      clearInterval(lockRenewalInterval);
      releaseSessionLock(session_id, lockId);
      setSessionRuntimeStatus(session_id, 'idle');
    });
    setPendingCollect(session_id, collectPromise);

    return new Response(streamForClient, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  } catch (error) {
    // Release lock and reset status on error (only if lock was acquired)
    if (activeSessionId && activeLockId) {
      try {
        releaseSessionLock(activeSessionId, activeLockId);
        setSessionRuntimeStatus(activeSessionId, 'idle', error instanceof Error ? error.message : 'Unknown error');
      } catch { /* best effort */ }
    }

    const message = error instanceof Error ? error.message : 'Internal server error';
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

async function collectStreamResponse(
  stream: ReadableStream<string>,
  sessionId: string,
  telegramOpts: { sessionId?: string; sessionTitle?: string; workingDirectory?: string },
  onComplete?: () => void,
) {
  console.log('[collectStreamResponse] sessionId:', sessionId);
  const reader = stream.getReader();
  const contentBlocks: MessageContentBlock[] = [];
  let currentText = '';
  let hasError = false;
  let errorMessage = '';
  // Dedup layer: skip duplicate tool_result events by tool_use_id
  const seenToolResultIds = new Set<string>();
  // Track reasoning block timing for duration
  let reasoningStartTime: number | null = null;
  let tokenUsage: TokenUsage | undefined;

  function readWithTimeout(reader: ReadableStreamDefaultReader<string>, ms: number) {
    return new Promise<ReadableStreamReadResult<string>>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new DOMException('Reader timeout', 'AbortError'));
      }, ms);
      reader.read().then(
        (result) => { clearTimeout(timer); resolve(result); },
        (err) => { clearTimeout(timer); reject(err); },
      );
    });
  }

  try {
    let streamDone = false;
    while (!streamDone) {
      const interrupted = wasSessionInterrupted(sessionId);
      let done: boolean;
      let value: string | undefined;
      if (interrupted) {
        try {
          const result = await readWithTimeout(reader, 10_000);
          done = result.done;
          value = result.value;
        } catch (readErr) {
          if (readErr instanceof DOMException && readErr.name === 'AbortError') {
            break;
          }
          throw readErr;
        }
      } else {
        const result = await reader.read();
        done = result.done;
        value = result.value;
      }
      if (done) break;

      const lines = value!.split('\n');
      for (const line of lines) {
        if (line.startsWith('data: ')) {
          try {
            const event: SSEEvent = JSON.parse(line.slice(6));
            if (event.type === 'permission_request' || event.type === 'tool_output') {
              // Skip permission_request and tool_output events - not saved as message content
            } else if (event.type === 'text') {
              // Close reasoning block and record duration if needed
              if (reasoningStartTime !== null) {
                const lastBlock = contentBlocks[contentBlocks.length - 1];
                if (lastBlock?.type === 'reasoning') {
                  (lastBlock as { type: 'reasoning'; reasoning: string; duration?: number }).duration =
                    Math.ceil((Date.now() - reasoningStartTime) / 1000);
                }
                reasoningStartTime = null;
              }
              currentText += event.data;
            } else if (event.type === 'reasoning') {
              // Flush any accumulated text before reasoning block
              if (currentText.trim()) {
                contentBlocks.push({ type: 'text', text: currentText });
                currentText = '';
              }
              const lastBlock = contentBlocks[contentBlocks.length - 1];
              if (lastBlock?.type === 'reasoning') {
                (lastBlock as { type: 'reasoning'; reasoning: string }).reasoning += event.data;
              } else {
                reasoningStartTime = Date.now();
                contentBlocks.push({ type: 'reasoning', reasoning: event.data });
              }
            } else if (event.type === 'tool_use_pending') {
              // Ignore pending events — full tool_use will follow
            } else if (event.type === 'tool_use') {
              // Close reasoning block and record duration before tool_use
              if (reasoningStartTime !== null) {
                const lastBlock = contentBlocks[contentBlocks.length - 1];
                if (lastBlock?.type === 'reasoning') {
                  (lastBlock as { type: 'reasoning'; reasoning: string; duration?: number }).duration =
                    Math.ceil((Date.now() - reasoningStartTime) / 1000);
                }
                reasoningStartTime = null;
              }
              // Flush any accumulated text before the tool use block
              if (currentText.trim()) {
                contentBlocks.push({ type: 'text', text: currentText });
                currentText = '';
              }
              try {
                const toolData = JSON.parse(event.data);
                contentBlocks.push({
                  type: 'tool_use',
                  id: toolData.id,
                  name: toolData.name,
                  input: toolData.input,
                });
              } catch {
                // skip malformed tool_use data
              }
            } else if (event.type === 'tool_result') {
              try {
                const resultData = JSON.parse(event.data);
                const newBlock = {
                  type: 'tool_result' as const,
                  tool_use_id: resultData.tool_use_id,
                  content: resultData.content,
                  is_error: resultData.is_error || false,
                };
                // Last-wins: if same tool_use_id already exists, replace it
                // (user handler's result may be more complete than PostToolUse's)
                if (seenToolResultIds.has(resultData.tool_use_id)) {
                  const idx = contentBlocks.findIndex(
                    (b) => b.type === 'tool_result' && 'tool_use_id' in b && b.tool_use_id === resultData.tool_use_id
                  );
                  if (idx >= 0) {
                    contentBlocks[idx] = newBlock;
                  }
                } else {
                  seenToolResultIds.add(resultData.tool_use_id);
                  contentBlocks.push(newBlock);
                }
              } catch {
                // skip malformed tool_result data
              }
            } else if (event.type === 'compact') {
              if (currentText.trim()) {
                contentBlocks.push({ type: 'text', text: currentText });
                currentText = '';
              }
              try {
                const compactData = JSON.parse(event.data);
                const existingIdx = contentBlocks.findIndex(
                  (b) => b.type === 'compact' && b.phase !== 'end'
                );
                if (existingIdx >= 0) {
                  const block = contentBlocks[existingIdx];
                  if (block.type === 'compact') {
                    if (compactData.text) block.content = (block.content ?? '') + compactData.text;
                    if (compactData.phase === 'end') {
                      block.phase = 'end';
                      block.summary = compactData.summary ?? '';
                    }
                  }
                } else {
                  contentBlocks.push({
                    type: 'compact',
                    phase: compactData.phase,
                    summary: compactData.summary,
                    content: compactData.text,
                  });
                }
              } catch {
                // skip malformed compact data
              }
            } else if (event.type === 'status') {
              try {
                const statusData = JSON.parse(event.data);
                if (statusData.session_id) {
                  updateSdkSessionId(sessionId, statusData.session_id);
                }
                if (statusData.model) {
                  updateSessionModel(sessionId, statusData.model);
                }
                if (statusData.notification && statusData.title === 'Warning' && statusData.message) {
                  contentBlocks.push({ type: 'warning', content: statusData.message });
                }
              } catch {
                // skip malformed status data
              }
            } else if (event.type === 'task_update') {
              // Sync SDK TodoWrite tasks to local DB
              try {
                const taskData = JSON.parse(event.data);
                if (taskData.session_id && taskData.todos) {
                  syncSdkTasks(taskData.session_id, taskData.todos);
                }
              } catch {
                // skip malformed task_update data
              }
            } else if (event.type === 'error') {
              hasError = true;
              errorMessage = event.data || 'Unknown error';
            } else if (event.type === 'result') {
              try {
                const resultData = JSON.parse(event.data);
                if (isSdkResultError(resultData) && resultData.subtype) {
                  hasError = true;
                  errorMessage = resultData.errors?.join('\n') || getSdkResultErrorMessage(resultData.subtype, resultData.num_turns);
                  if (currentText.trim()) {
                    contentBlocks.push({ type: 'text', text: currentText });
                    currentText = '';
                  }
                  contentBlocks.push({ type: 'text', text: `**Error:** ${errorMessage}` });
                }
                if (resultData.session_id) {
                  updateSdkSessionId(sessionId, resultData.session_id);
                }
                if (resultData.usage) {
                  tokenUsage = {
                    inputTokens: resultData.usage.input_tokens ?? 0,
                    outputTokens: resultData.usage.output_tokens ?? 0,
                    totalInputTokens: resultData.usage.total_input_tokens ?? 0,
                    cacheReadTokens: resultData.usage.cache_read_input_tokens ?? 0,
                    cacheCreationTokens: resultData.usage.cache_creation_input_tokens ?? 0,
                  };
                }
              } catch {
                // skip malformed result data
              }
            } else if (event.type === 'stopped' || event.type === 'done') {
              streamDone = true;
            }
          } catch {
            // skip malformed lines
          }
        }
      }
    }

    reader.cancel().catch(() => {});

    // Close reasoning block and record duration if still open
    if (reasoningStartTime !== null) {
      const lastBlock = contentBlocks[contentBlocks.length - 1];
      if (lastBlock?.type === 'reasoning') {
        (lastBlock as { type: 'reasoning'; reasoning: string; duration?: number }).duration =
          Math.ceil((Date.now() - reasoningStartTime) / 1000);
      }
      reasoningStartTime = null;
    }

    // Flush any remaining text
    if (currentText.trim()) {
      contentBlocks.push({ type: 'text', text: currentText });
    }

    if (contentBlocks.length > 0) {
      // If the message is text-only (no tool calls), store as plain text
      // for backward compatibility with existing message rendering.
      // If it contains tool calls, store as structured JSON.
      const hasStructuredBlocks = contentBlocks.some(
        (b) => b.type === 'tool_use' || b.type === 'tool_result' || b.type === 'reasoning' || b.type === 'compact' || b.type === 'warning'
      );

      const content = hasStructuredBlocks
        ? JSON.stringify(contentBlocks)
        : contentBlocks
          .filter((b): b is Extract<MessageContentBlock, { type: 'text' }> => b.type === 'text')
          .map((b) => b.text)
          .join('')
          .trim();

      if (content) {
        try {
          addMessage(sessionId, 'assistant', content, tokenUsage);
        } catch (dbError) {
          console.warn('[collectStreamResponse] Failed to save assistant message (session may have been deleted):', dbError instanceof Error ? dbError.message : dbError);
        }
      }
    }
  } catch (e) {
    hasError = true;
    errorMessage = e instanceof Error ? e.message : 'Stream reading error';
    // Stream reading error - best effort save
    if (currentText.trim()) {
      contentBlocks.push({ type: 'text', text: currentText });
    }
    if (contentBlocks.length > 0) {
      const hasToolBlocks = contentBlocks.some(
        (b) => b.type === 'tool_use' || b.type === 'tool_result'
      );
      const content = hasToolBlocks
        ? JSON.stringify(contentBlocks)
        : contentBlocks
          .filter((b): b is Extract<MessageContentBlock, { type: 'text' }> => b.type === 'text')
          .map((b) => b.text)
          .join('')
          .trim();
      if (content) {
        try {
          addMessage(sessionId, 'assistant', content, tokenUsage);
        } catch {
          // Session deleted during streaming — nothing to save
        }
      }
    }
  } finally {
    // Telegram notifications: completion or error (fire-and-forget)
    if (hasError) {
      notifySessionError(errorMessage, telegramOpts).catch(() => { });
    } else {
      // Extract text summary for the completion notification
      const textSummary = contentBlocks
        .filter((b): b is Extract<MessageContentBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('')
        .trim();
      notifySessionComplete(textSummary || undefined, telegramOpts).catch(() => { });
    }
    onComplete?.();
  }
}
