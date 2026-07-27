import { createAgent, initCronTools, setQuestionHandler } from '@zerone-agent/open-agent-sdk';
import type { Agent } from '@zerone-agent/open-agent-sdk';
import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { FileMemoryProvider, type MemoryChangedEvent } from './memory/file-provider';
import { createMemoryTool } from './memory/memory-tool';
import { createMemorySearchTool } from './memory/memory-search-tool';
import { createSessionSearchTool } from './memory/session-search-tool';
import { MemorySummary } from './memory/summary';
import type { MemoryTarget } from './memory/types';
import type { AgentStreamOptions, SSEEvent } from '@/types';
import { isImageFile } from '@/types';
import { SqliteCronStorage } from './cron/cron-storage';
import { registerConversation, unregisterConversation, wasSessionInterrupted, clearSessionInterrupted, getInterruptedTimestamp } from './conversation-registry';
import { setCachedMcpStatus } from './agent-sdk-capabilities';
import { updateSdkSessionId, getAllSessions, getLatestMessage, getMessages, getMessagesAfterTime, updateMessageSdkId } from './db';
import { createCanUseToolHandler, SessionApprovedRegistry } from './permission-policy';
import { registerPendingQuestion, rejectPendingQuestion, rejectPendingQuestionsForSession } from './question-registry';
import { resolveForAgentRuntime } from './provider-resolver';
import { notifyPermissionRequest } from './telegram-bot';
import { classifyError, formatClassifiedError } from './error-classifier';
import { DreamScheduler, DEFAULT_GLOBAL_DREAM_PROMPT } from './dreaming';
import { resolveAgentStreamConfig } from './agent-client/resolve-config';
import { buildFinalPrompt } from './agent-client/build-prompt';
import {
  assistantHandler,
  toolResultHandler,
  partialMessageHandler,
  subagentHandler,
  compactHandler,
  systemHandler,
  resultHandler,
  keepAliveHandler,
  type StreamContext,
} from './agent-client/stream-handlers';

// ── Module-level init ──

const sharedMemoryEvents = new EventEmitter();

const summaryMemoryProvider = new FileMemoryProvider(undefined, { footprintSource: 'summary', events: sharedMemoryEvents });
const dreamingMemoryProvider = new FileMemoryProvider(undefined, { footprintSource: 'dreaming', events: sharedMemoryEvents });
initCronTools(new SqliteCronStorage(), {});

const summaryMemoryTool = createMemoryTool(summaryMemoryProvider, { allowedTargets: ['workspace'] as MemoryTarget[] });
const summaryMemorySearchTool = createMemorySearchTool(summaryMemoryProvider);
const summarySessionSearchTool = createSessionSearchTool(summaryMemoryProvider);
const dreamingMemoryTool = createMemoryTool(dreamingMemoryProvider, { allowExplicitWorkspace: true });
const dreamingMemorySearchTool = createMemorySearchTool(dreamingMemoryProvider);

const MEMORY_SUMMARY_INTERVAL_MS = 60 * 60 * 1000;
const MEMORY_SUMMARY_INACTIVITY_MS = 30 * 60 * 1000;
const BACKGROUND_AGENT_TIMEOUT_MS = 10 * 60 * 1000;
let memorySummaryScheduler: MemorySummary | null = null;

export function initMemorySummaryScheduler(): void {
  if (memorySummaryScheduler) return;

  memorySummaryScheduler = new MemorySummary({
    intervalMs: MEMORY_SUMMARY_INTERVAL_MS,
    inactivityThresholdMs: MEMORY_SUMMARY_INACTIVITY_MS,
    memoryProvider: summaryMemoryProvider,
    tools: [summaryMemoryTool, summaryMemorySearchTool, summarySessionSearchTool],
    callAgent: async (systemPrompt, userPrompt, context, options) => {
      const resolved = resolveForAgentRuntime();
      const agent = createAgent({
        apiKey: resolved.provider?.api_key ?? undefined,
        baseURL: resolved.provider?.base_url ?? undefined,
        apiType: resolved.apiType,
        model: resolved.model,
        maxTurns: 10,
        permissionMode: 'bypassPermissions',
        allowedTools: context.allowedTools,
        tools: context.tools,
        systemPrompt,
      });
      try {
        const result = await agent.prompt(userPrompt, {
          abortSignal: combineAbortSignals(options?.abortSignal, BACKGROUND_AGENT_TIMEOUT_MS),
        });
        return result;
      } catch (err) {
        console.warn('[memory-summary] callAgent error', { error: String(err) });
        return null;
      } finally {
        agent.close().catch(() => {});
      }
    },
    getSessions: () => getAllSessions(),
    getLatestMessage: (sessionId) => getLatestMessage(sessionId),
    getRecentMessages: async (sessionId, afterTime) => {
      const { messages } = getMessagesAfterTime(sessionId, afterTime, { limit: 500 });
      return messages.map((m) => {
        let content = m.content;
        if (content.startsWith('[')) {
          try {
            const blocks = JSON.parse(content);
            const parts: string[] = [];
            for (const b of blocks) {
              if (b.type === 'text' && b.text) parts.push(b.text);
            }
            content = parts.length > 0 ? parts.join('\n') : '';
          } catch { /* not JSON, use as-is */ }
        }
        return { role: m.role, content };
      });
    },
  });
  memorySummaryScheduler.start();
}

export function stopMemorySummaryScheduler(): void {
  memorySummaryScheduler?.stop();
  memorySummaryScheduler = null;
}

export function isMemorySummarySchedulerRunning(): boolean {
  return memorySummaryScheduler !== null;
}

// Dreaming 调度器：每天凌晨 3:00 自动整理记忆
// 遍历所有 enabled=true 且有记忆文件的 Agent，串行执行 Dreaming
let dreamScheduler: DreamScheduler | null = null;

export function initDreamScheduler(): void {
  if (dreamScheduler) return;

  dreamScheduler = new DreamScheduler({
    schedule: '0 3 * * *',
    systemPrompt: DEFAULT_GLOBAL_DREAM_PROMPT,
    memoryProvider: dreamingMemoryProvider,
    callAgent: async (systemPrompt, userPrompt, options) => {
      const resolved = resolveForAgentRuntime();
      const agent = createAgent({
        apiKey: resolved.provider?.api_key ?? undefined,
        baseURL: resolved.provider?.base_url ?? undefined,
        apiType: resolved.apiType,
        model: resolved.model,
        maxTurns: 20,
        permissionMode: 'bypassPermissions',
        allowedTools: ['Memory', 'MemorySearch'],
        tools: [dreamingMemoryTool, dreamingMemorySearchTool],
        systemPrompt,
      });
      try {
        return await agent.prompt(userPrompt, {
          abortSignal: combineAbortSignals(options?.abortSignal, BACKGROUND_AGENT_TIMEOUT_MS),
        });
      } finally {
        agent.close().catch(() => {});
      }
    },
    getRecentMessages: async (limit) => {
      const db = (await import('./db')).getDb();
      const rows = db
        .prepare(
          `SELECT m.role, m.content, m.created_at
           FROM messages m
           ORDER BY m.created_at DESC
           LIMIT ?`
        )
        .all(limit) as Array<{
          role: string;
          content: string;
          created_at: string;
        }>;

      return rows.map((m) => {
        let content = m.content;
        if (content.startsWith('[')) {
          try {
            const blocks = JSON.parse(content);
            const parts: string[] = [];
            for (const b of blocks) {
              if (b.type === 'text' && b.text) parts.push(b.text);
            }
            content = parts.length > 0 ? parts.join('\n') : '';
          } catch { /* not JSON, use as-is */ }
        }
        return { role: m.role, content, created_at: m.created_at };
      });
    },
    onComplete: (result) => {
      console.log('[dream-scheduler] Dreaming 完成', {
        agentId: result.agentId,
        toolCallCount: result.summary.toolCallCount,
        totalEntries: result.summary.totalEntries,
      });
    },
    onError: (error) => {
      console.error('[dream-scheduler] Dreaming 错误', { error: error.message });
    },
  });

  dreamScheduler.start();
  console.log('[dream-scheduler] 已启动');
}

export function stopDreamScheduler(): void {
  dreamScheduler?.stop();
  dreamScheduler = null;
}

export function isDreamSchedulerRunning(): boolean {
  return dreamScheduler !== null;
}

export async function suspendBackgroundMaintenanceForSystemSleep(): Promise<void> {
  await Promise.all([
    dreamScheduler?.suspendForSystemSleep(),
    memorySummaryScheduler?.suspendForSystemSleep(),
  ]);
}

export async function resumeBackgroundMaintenanceFromSystemSleep(): Promise<void> {
  await Promise.all([
    dreamScheduler?.resumeFromSystemSleep(),
    memorySummaryScheduler?.resumeFromSystemSleep(),
  ]);
}

export async function reconcileBackgroundMaintenanceAfterStartup(): Promise<void> {
  // Cron and Dreaming reconcile their latest missed run as part of start().
  // Summary has no standalone scheduler startup run, so reconcile it here.
  await memorySummaryScheduler?.reconcileAfterStartup();
}

function combineAbortSignals(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// ── Exports ──

export function invalidateClientCache(): void {
  // No-op: no CLI path cache to invalidate
}

function formatSSE(event: SSEEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

// ── AskUserQuestion routing ──
//
// The SDK's setQuestionHandler is a module-level global singleton: the most
// recent registration wins for ALL concurrent sessions. Previously each
// streamChat() re-registered the handler with a closure over its own
// ReadableStream controller, which meant the LAST session's controller was
// used for every session — causing cross-session popups and
// "Controller is already closed" errors once that controller's stream ended.
//
// Fix: register the handler ONCE. It resolves the correct session's
// controller via AsyncLocalStorage, which propagates through the agent's
// async query loop so each concurrent session sees its own context.

interface AskUserStreamContext {
  sessionId: string;
  controller: ReadableStreamDefaultController<string>;
}

const askUserContextALS = new AsyncLocalStorage<AskUserStreamContext>();

let askUserHandlerRegistered = false;

function ensureAskUserQuestionHandler(): void {
  if (askUserHandlerRegistered) return;
  askUserHandlerRegistered = true;

  setQuestionHandler(async (question, questionOptions, allowMultiselect) => {
    const ctx = askUserContextALS.getStore();
    if (!ctx) {
      console.warn('[agent-client] AskUserQuestion invoked without an active stream context');
      return '[Non-interactive] No active session is available to answer this question right now.';
    }

    const { sessionId, controller } = ctx;
    const { questionId, promise } = registerPendingQuestion(question, questionOptions, sessionId);

    try {
      controller.enqueue(formatSSE({
        type: 'user_question',
        data: JSON.stringify({
          questionId,
          question,
          options: questionOptions,
          allow_multiselect: !!allowMultiselect,
        }),
      }));
    } catch (err) {
      console.warn(`[agent-client] Failed to send user_question SSE (id: ${questionId}):`, err);
      rejectPendingQuestion(questionId);
      throw new Error('Session stream is no longer active');
    }

    let answer: string;
    try {
      answer = await promise;
    } finally {
      try {
        controller.enqueue(formatSSE({
          type: 'question_resolved',
          data: JSON.stringify({ questionId }),
        }));
      } catch (err) {
        console.warn(`[agent-client] Failed to send question_resolved SSE (id: ${questionId}):`, err);
      }
    }
    return answer;
  });
}

// Register the global handler as soon as the module loads.
ensureAskUserQuestionHandler();

// ── streamChat ──

export function streamChat(options: AgentStreamOptions): ReadableStream<string> {
  const {
    prompt,
    sessionId,
    abortController,
    files,
    onRuntimeStatusChange,
    onSafeBoundary,
    effort,
    currentUserMessageId,
  } = options;

  return new ReadableStream<string>({
    async start(controller) {
      let sdkAgent: Agent | null = null;
      let forceClosed = false;
      let interruptCheckInterval: ReturnType<typeof setInterval> | undefined;

      const onMemoryChanged = (event: MemoryChangedEvent) => {
        const targetLabel = event.target === 'memory' ? '长期记忆' : '用户画像';
        const actionLabel = event.action === 'add' ? '已记住'
          : event.action === 'replace' ? '已更新'
          : '已遗忘';
        controller.enqueue(formatSSE({
          type: 'status',
          data: JSON.stringify({
            notification: true,
            type: 'memory-changed',
            action: event.action,
            target: event.target,
            title: `🧠 ${actionLabel}`,
            message: `${targetLabel}：${event.summary}`,
          }),
        }));
      };
      sharedMemoryEvents.on('memory-changed', onMemoryChanged);

      const enqueue = (event: SSEEvent) => {
        controller.enqueue(formatSSE(event));
      };

      let resolved: (Awaited<ReturnType<typeof resolveAgentStreamConfig>>)['resolved'] | undefined;
      try {
        // ── Step 1: Resolve config ──
        const requestMemoryProvider = new FileMemoryProvider(undefined, {
          footprintSource: 'session',
          events: sharedMemoryEvents,
          sessionId,
        });
        const config = await resolveAgentStreamConfig(options, requestMemoryProvider, enqueue);
        const { agentOptions, shouldResume, resolvedWorkingDirectory, skipPermissions, telegramOpts } = config;
        resolved = config.resolved;

        // ── Step 2: Permission handler ──
        if (!skipPermissions) {
          agentOptions.canUseTool = createCanUseToolHandler({
            sessionId,
            workingDir: resolvedWorkingDirectory.path,
            getPermissionProfile: options.getPermissionProfile,
            sendSSE: (event) => {
              controller.enqueue(formatSSE({
                type: 'permission_request',
                data: JSON.stringify(event),
              }));
            },
            abortSignal: abortController?.signal,
            onWaitingPermission: () => {
              onRuntimeStatusChange?.('waiting_permission');
            },
            onPermissionResolved: (permissionRequestId) => {
              controller.enqueue(formatSSE({
                type: 'permission_resolved',
                data: JSON.stringify({ permissionRequestId }),
              }));
              onRuntimeStatusChange?.('running');
            },
            notifyPermissionRequest: (toolName, input) => {
              notifyPermissionRequest(toolName, input, telegramOpts).catch(() => { });
            },
          });
        }

        // ── Step 3: Build prompt ──
        // 只在非 resume（首次对话 / revert fallback / 工作目录丢失）时才查 DB 取对话
        // 历史。resume 场景 SDK 自行管理历史，无需客户端传入，避免每次发消息都白查 50 条。
        let conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
        if (!shouldResume && options.sessionId) {
          const { messages: recentMsgs } = getMessages(options.sessionId, { limit: 50 });
          conversationHistory = recentMsgs.slice(0, -1).map(m => ({
            role: m.role as 'user' | 'assistant',
            content: m.content,
          }));
        }
        const finalPrompt = await buildFinalPrompt({
          prompt,
          files,
          imageAgentMode: options.imageAgentMode,
          useHistory: !shouldResume,
          conversationHistory,
          workingDirectory: resolvedWorkingDirectory.path,
        });
        console.log('[agent-client] Final prompt type:', typeof finalPrompt);
        if (Array.isArray(finalPrompt)) {
          for (const [i, block] of finalPrompt.entries()) {
            if (block.type === 'text') {
              console.log(`[agent-client] Final prompt block[${i}] (text):`, block.text);
            } else {
              console.log(`[agent-client] Final prompt block[${i}] (${block.type}):`, JSON.stringify(block).slice(0, 200));
            }
          }
        } else {
          console.log('[agent-client] Final prompt (full):', finalPrompt);
        }

        if (shouldResume) {
          agentOptions.resume = options.sdkSessionId;
          console.log('[agent-client] Resuming session:', options.sdkSessionId);
        }

        const logAgentOptions = () => ({
          cwd: agentOptions.cwd,
          apiKey: agentOptions.apiKey ? '***' : undefined,
          baseURL: agentOptions.baseURL,
          apiType: agentOptions.apiType,
          model: agentOptions.model,
          contextWindow: agentOptions.contextWindow,
          appendSystemPrompt: !!agentOptions.appendSystemPrompt,
          thinking: agentOptions.thinking,
          effort: agentOptions.effort,
          settingSources: agentOptions.settingSources,
          mcpServers: agentOptions.mcpServers ? Object.keys(agentOptions.mcpServers) : [],
        });

        console.log('[agent-client] Final agent options:', logAgentOptions());
        console.log('[agent-client] Creating agent...');
        sdkAgent = createAgent(agentOptions);
        const pendingMcpStatus = Object.keys(agentOptions.mcpServers || {}).map((name) => ({
          name,
          status: 'pending',
          toolCount: 0,
        }));
        setCachedMcpStatus(resolved.provider?.id || '', pendingMcpStatus);
        registerConversation(sessionId, sdkAgent);

        // ── Step 4: Bind stream context for AskUserQuestion routing ──
        // The global handler (registered once at module load) reads this via
        // AsyncLocalStorage so the user_question SSE is enqueued on THIS
        // session's controller, not whichever session registered last.
        askUserContextALS.enterWith({ sessionId, controller });

        // ── Step 5: Stream conversation ──
        console.log('[agent-client] Starting query with final prompt...');
        const conversation = sdkAgent.query(
          finalPrompt as unknown as string,
        );

        let sdkUserIdCaptured = false;
        let pendingToolUseIds = new Set<string>();

        interruptCheckInterval = sessionId ? setInterval(() => {
          if (!wasSessionInterrupted(sessionId)) return;
          const markedAt = getInterruptedTimestamp(sessionId);
          if (!markedAt || Date.now() - markedAt < 1500) return;
          if (forceClosed) return;
          forceClosed = true;
          clearInterval(interruptCheckInterval);
          clearSessionInterrupted(sessionId);
          console.info('[agent-client] SDK did not close within 1.5s after interrupt, force-closing stream');
          try { controller.enqueue(formatSSE({ type: 'stopped', data: '' })); } catch {}
          try { controller.close(); } catch {}
        }, 200) : undefined;

        const streamCtx: StreamContext = {
          enqueue,
          sessionId,
          agentRef: { current: sdkAgent },
          agentOptions,
          providerId: resolved.provider?.id || '',
          telegramOpts,
          requestedModel: options.model,
        };

        streamLoop: for await (const message of conversation) {
          if (abortController?.signal.aborted) {
            break;
          }

          switch ((message as { type: string }).type) {
            case 'user': {
              const userMsg = message as import('@zerone-agent/open-agent-sdk').SDKUserMessage;
              if (!sdkUserIdCaptured && currentUserMessageId && userMsg.uuid) {
                sdkUserIdCaptured = true;
                try {
                  updateMessageSdkId(currentUserMessageId, userMsg.uuid);
                  console.log('[agent-client] Captured sdk_message_id', { dbMessageId: currentUserMessageId, sdkUuid: userMsg.uuid });
                } catch (e) {
                  console.warn('[agent-client] Failed to persist sdk_message_id', e);
                }
              }
              break;
            }

            case 'assistant': {
              const assistantMsg = message as import('@zerone-agent/open-agent-sdk').SDKAssistantMessage;
              if (assistantMsg.uuid) {
                try {
                  controller.enqueue(formatSSE({
                    type: 'assistant_uuid',
                    data: assistantMsg.uuid,
                  }));
                } catch {}
              }
              assistantHandler(assistantMsg, streamCtx);
              pendingToolUseIds = new Set(
                assistantMsg.message.content
                  .filter((block) => block.type === 'tool_use')
                  .map((block) => block.id),
              );
              if (pendingToolUseIds.size === 0 && onSafeBoundary?.('assistant_complete')) {
                abortController?.abort(new Error('Steered by queued user message'));
                break streamLoop;
              }
              break;
            }

            case 'tool_result': {
              toolResultHandler(
                message as import('@zerone-agent/open-agent-sdk').SDKToolResultMessage,
                streamCtx,
              );
              pendingToolUseIds.delete(
                (message as import('@zerone-agent/open-agent-sdk').SDKToolResultMessage).result.tool_use_id,
              );
              if (pendingToolUseIds.size === 0 && onSafeBoundary?.('tool_results_complete')) {
                abortController?.abort(new Error('Steered by queued user message'));
                break streamLoop;
              }
              break;
            }

            case 'partial_message': {
              partialMessageHandler(message as import('@zerone-agent/open-agent-sdk').SDKPartialMessage, streamCtx);
              break;
            }

            case 'subagent': {
              subagentHandler(message as import('@zerone-agent/open-agent-sdk').SDKSubagentMessage, streamCtx);
              break;
            }

            case 'compact': {
              compactHandler(message as unknown as { type: 'compact'; phase: string; text?: string; summary?: string }, streamCtx);
              break;
            }

            case 'system': {
              systemHandler(message, streamCtx);
              break;
            }

            case 'result': {
              resultHandler(message as import('@zerone-agent/open-agent-sdk').SDKResultMessage, streamCtx);
              break;
            }

            default: {
              if ((message as { type: string }).type === 'keep_alive') {
                keepAliveHandler(streamCtx);
              }
              break;
            }
          }
        }

        if (sessionId && wasSessionInterrupted(sessionId)) {
          clearSessionInterrupted(sessionId);
        }

        if (!forceClosed) {
          controller.enqueue(formatSSE({ type: 'done', data: '' }));
          controller.close();
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          console.info('[agent-client] Stream aborted by client (stop button)');
          if (!forceClosed) {
            try { controller.enqueue(formatSSE({ type: 'done', data: '' })); } catch {}
            try { controller.close(); } catch {}
          }
          return;
        }
        const isAbort = abortController?.signal.aborted ||
          (error instanceof Error && (
            error.message === 'The operation was aborted' ||
            error.message === 'aborted' ||
            error.name === 'AbortError'
          ));
        if (isAbort) {
          console.info('[agent-client] Stream aborted (detected via signal or message)');
          if (!forceClosed) {
            try { controller.enqueue(formatSSE({ type: 'done', data: '' })); } catch {}
            try { controller.close(); } catch {}
          }
          return;
        }
        if (sessionId && wasSessionInterrupted(sessionId)) {
          clearSessionInterrupted(sessionId);
          console.info('[agent-client] Stream interrupted via interrupt API (stop button)');
          if (!forceClosed) {
            try { controller.enqueue(formatSSE({ type: 'done', data: '' })); } catch {}
            try { controller.close(); } catch {}
          }
          return;
        }

        const rawMessage = error instanceof Error ? error.message : 'Unknown error';
        const stderrContent = error instanceof Error ? (error as { stderr?: string }).stderr : undefined;
        console.error('[agent-client] Stream error:', {
          message: rawMessage,
          stack: error instanceof Error ? error.stack : undefined,
          cause: error instanceof Error ? (error as { cause?: unknown }).cause : undefined,
          stderr: stderrContent,
          code: error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined,
        });
        console.error('[agent-client] Full error object:', error);

        const classified = classifyError({
          error,
          stderr: stderrContent,
          providerName: resolved?.provider?.name,
          baseUrl: resolved?.provider?.base_url ?? undefined,
          hasImages: files && files.some(f => isImageFile(f.type)),
          effortSet: !!effort,
        });

        const errorMessage = formatClassifiedError(classified);
        if (!forceClosed) {
          controller.enqueue(formatSSE({
            type: 'error',
            data: JSON.stringify({
              category: classified.category,
              userMessage: classified.userMessage,
              actionHint: classified.actionHint,
              retryable: classified.retryable,
              providerName: classified.providerName,
              details: classified.details,
              rawMessage: classified.rawMessage,
              _formattedMessage: errorMessage,
            }),
          }));
          controller.enqueue(formatSSE({ type: 'done', data: '' }));
        }

        if (sessionId) {
          try {
            updateSdkSessionId(sessionId, '');
            console.warn('[agent-client] Cleared stale sdk_session_id for session', sessionId);
          } catch {
            // best effort
          }
        }

        if (!forceClosed) {
          controller.close();
        }
      } finally {
        if (interruptCheckInterval) clearInterval(interruptCheckInterval);
        if (sessionId) {
          clearSessionInterrupted(sessionId);
          rejectPendingQuestionsForSession(sessionId);
        }
        sharedMemoryEvents.off('memory-changed', onMemoryChanged);
        unregisterConversation(sessionId);
        SessionApprovedRegistry.clear(sessionId);
        sdkAgent?.close().catch(() => { });
      }
    },

    cancel() {
      abortController?.abort();
    },
  });
}
