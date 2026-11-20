import { createAgent } from '@zerone-agent/agent-sdk';
import { createSdkDiagnostics } from './agent-client/diagnostics';
import type { Agent } from '@zerone-agent/agent-sdk';
import { FileMemoryProvider, type MemoryChangedEvent } from './memory/file-provider';
import { createSessionSearchTool } from './memory/session-search-tool';
import { MemorySummary } from './memory/summary';
import { readMemorySettings, resolveMemoryModel } from './memory/settings';
import { getMemoryService, memoryEvents, restrictMemoryService, promoteWorkspaceMemory, resumeWorkspacePromotions } from './memory/service';
import type { AgentRuntimeEvent, AgentStreamOptions } from '@/types';
import { isImageFile } from '@/types';
import { getSdkCronService } from './cron/cron-service';
import { registerConversation, unregisterConversation, wasSessionInterrupted, clearSessionInterrupted, getInterruptedTimestamp } from './conversation-registry';
import { setCachedMcpStatus } from './agent-sdk-capabilities';
import { updateSdkSessionId, getAllSessions, getLatestMessage, getMessages, getMessagesAfterTime, updateMessageSdkId } from './db';
import { createCanUseToolHandler, SessionApprovedRegistry } from './permission-policy';
import { rejectPendingQuestionsForSession } from './question-registry';
import { resolveForAgentRuntime } from './provider-resolver';
import { notifyPermissionRequest } from './telegram-bot';
import { classifyError, formatClassifiedError } from './error-classifier';
import { createDiagnosticLogger } from './diagnostic-log';
import { DreamScheduler, DEFAULT_GLOBAL_DREAM_PROMPT } from './dreaming';
import { resolveAgentStreamConfig } from './agent-client/resolve-config';
import { buildFinalPrompt } from './agent-client/build-prompt';
import { createAgentToolServices, createAskUserHandler } from './agent-client/tool-services';
import { installDevLlmRequestTrace, traceLlmRequestSession } from './agent-client/llm-request-trace';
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

const sharedMemoryEvents = memoryEvents;

const summaryMemoryProvider = new FileMemoryProvider(undefined, { footprintSource: 'summary', events: sharedMemoryEvents });
const dreamingMemoryProvider = new FileMemoryProvider(undefined, { footprintSource: 'dreaming', events: sharedMemoryEvents });

const summarySessionSearchTool = createSessionSearchTool(summaryMemoryProvider, { deferred: false });

const MEMORY_SUMMARY_INTERVAL_MS = 60 * 60 * 1000;
const MEMORY_SUMMARY_INACTIVITY_MS = 30 * 60 * 1000;
const BACKGROUND_AGENT_TIMEOUT_MS = 10 * 60 * 1000;
const diagnosticLog = createDiagnosticLogger({ source: 'server' });
installDevLlmRequestTrace();
let memorySummaryScheduler: MemorySummary | null = null;

export function initMemorySummaryScheduler(): void {
  if (memorySummaryScheduler) return;

  memorySummaryScheduler = new MemorySummary({
    intervalMs: MEMORY_SUMMARY_INTERVAL_MS,
    inactivityThresholdMs: MEMORY_SUMMARY_INACTIVITY_MS,
    memoryProvider: summaryMemoryProvider,
    tools: [summarySessionSearchTool],
    prepareRun: () => {
      const settings = readMemorySettings();
      return { taskPrompt: settings.summaryPrompt, model: resolveMemoryModel(settings) };
    },
    callAgent: async (systemPrompt, userPrompt, context, options) => {
      const resolved = context.model ?? resolveForAgentRuntime();
      const memoryService = restrictMemoryService(
        await getMemoryService(), { writableScopes: ['workspace'] }, 'summary', context.workspace, 500,
      );
      const agent = createAgent({
        logger: createSdkDiagnostics(),
        apiKey: resolved.provider?.api_key ?? undefined,
        baseURL: resolved.provider?.base_url ?? undefined,
        apiType: resolved.apiType,
        model: resolved.model,
        cwd: context.workspace,
        permissionMode: 'bypassPermissions',
        customTools: context.tools,
        memoryService,
        agent: {
          description: 'Workspace memory summarizer',
          prompt: systemPrompt,
          capabilities: { allowedTools: context.allowedTools },
          maxTurns: 10,
        },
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
  const diagnosticLog = createDiagnosticLogger({ source: 'server' });

  dreamScheduler = new DreamScheduler({
    schedule: '0 3 * * *',
    systemPrompt: DEFAULT_GLOBAL_DREAM_PROMPT,
    promote: promoteWorkspaceMemory,
    resumePromotions: resumeWorkspacePromotions,
    prepareRun: () => {
      const settings = readMemorySettings();
      return { taskPrompt: settings.dreamingPrompt, model: resolveMemoryModel(settings) };
    },
    memoryProvider: dreamingMemoryProvider,
    callAgent: async (systemPrompt, userPrompt, options) => {
      const resolved = options?.model ?? resolveForAgentRuntime();
      const memoryService = restrictMemoryService(
        await getMemoryService(), { writableScopes: options?.workspace ? ['workspace'] : ['global', 'user'] },
        'dreaming', options?.workspace ?? null, 500,
      );
      const agent = createAgent({
        logger: createSdkDiagnostics(),
        apiKey: resolved.provider?.api_key ?? undefined,
        baseURL: resolved.provider?.base_url ?? undefined,
        apiType: resolved.apiType,
        model: resolved.model,
        permissionMode: 'bypassPermissions',
        cwd: options?.workspace ?? process.cwd(),
        memoryService,
        agent: {
          description: 'Global memory dreaming agent',
          prompt: systemPrompt,
          capabilities: { allowedTools: ['Memory', 'MemorySearch'] },
          maxTurns: 20,
        },
      });
      try {
        const toolResults: import('@zerone-agent/agent-sdk').SDKToolResultMessage['result'][] = [];
        let final: import('@zerone-agent/agent-sdk').SDKResultMessage | undefined;
        for await (const event of agent.query(userPrompt, {
          abortSignal: combineAbortSignals(options?.abortSignal, BACKGROUND_AGENT_TIMEOUT_MS),
        })) {
          if (event.type === 'tool_result') toolResults.push(event.result);
          if (event.type === 'result') final = event;
        }
        return {
          text: final?.result ?? '',
          messages: agent.getMessageLog(),
          toolResults,
          is_error: !final || final.is_error || final.subtype !== 'success' || final.truncated,
          errors: final?.errors,
        };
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
      diagnosticLog.info('dreaming-completed', {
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

// ── streamChat ──

export function streamChat(options: AgentStreamOptions): ReadableStream<AgentRuntimeEvent> {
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

  return new ReadableStream<AgentRuntimeEvent>({
    async start(controller) {
      let sdkAgent: Agent | null = null;
      let forceClosed = false;
      let interruptCheckInterval: ReturnType<typeof setInterval> | undefined;
      let sessionStartedAt: number | null = null;
      let sessionOutcome: 'completed' | 'aborted' | 'interrupted' | 'error' = 'completed';

      const onMemoryChanged = (event: MemoryChangedEvent) => {
        const targetLabel = event.target === 'memory' ? '长期记忆' : '用户画像';
        const actionLabel = event.action === 'add' ? '已记住'
          : event.action === 'replace' ? '已更新'
          : '已遗忘';
        controller.enqueue({
          type: 'status',
          data: JSON.stringify({
            notification: true,
            type: 'memory-changed',
            action: event.action,
            target: event.target,
            title: `🧠 ${actionLabel}`,
            message: `${targetLabel}：${event.summary}`,
          }),
        });
      };
      sharedMemoryEvents.on('memory-changed', onMemoryChanged);

      const enqueue = (event: AgentRuntimeEvent) => {
        controller.enqueue(event);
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
        agentOptions.toolServices = createAgentToolServices(
          createAskUserHandler(sessionId, enqueue),
        );
        agentOptions.cronService = getSdkCronService();

        // ── Step 2: Permission handler ──
        if (!skipPermissions) {
          agentOptions.canUseTool = createCanUseToolHandler({
            sessionId,
            workingDir: resolvedWorkingDirectory.path,
            getPermissionProfile: options.getPermissionProfile,
            emitPermissionRequest: (event) => {
              controller.enqueue({
                type: 'permission_request',
                data: JSON.stringify(event),
              });
            },
            abortSignal: abortController?.signal,
            onWaitingPermission: () => {
              onRuntimeStatusChange?.('waiting_permission');
            },
            onPermissionResolved: (permissionRequestId) => {
              controller.enqueue({
                type: 'permission_resolved',
                data: JSON.stringify({ permissionRequestId }),
              });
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
        if (shouldResume) {
          agentOptions.resume = options.sdkSessionId;
        }

        sdkAgent = createAgent(agentOptions);
        const activeAgent = sdkAgent;
        const pendingMcpStatus = Object.keys(agentOptions.mcpServers || {}).map((name) => ({
          name,
          status: 'pending',
          toolCount: 0,
        }));
        setCachedMcpStatus(resolved.provider?.id || '', pendingMcpStatus);
        registerConversation(sessionId, sdkAgent);

        // ── Step 4: Stream conversation ──
        sessionStartedAt = Date.now();
        diagnosticLog.info('session.start', {
          sessionId,
          sdkVersion: process.env.AGENT_SDK_VERSION || 'unknown',
        });
        const conversation = traceLlmRequestSession(sessionId, activeAgent.query(
          finalPrompt,
        ));

        let sdkUserIdCaptured = false;
        let pendingToolUseIds = new Set<string>();

        interruptCheckInterval = sessionId ? setInterval(() => {
          if (!wasSessionInterrupted(sessionId)) return;
          const markedAt = getInterruptedTimestamp(sessionId);
          if (!markedAt || Date.now() - markedAt < 1500) return;
          if (forceClosed) return;
          forceClosed = true;
          sessionOutcome = 'interrupted';
          clearInterval(interruptCheckInterval);
          clearSessionInterrupted(sessionId);
          console.info('[agent-client] SDK did not close within 1.5s after interrupt, force-closing stream');
          try { controller.enqueue({ type: 'stopped', data: '' }); } catch {}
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
            sessionOutcome = 'aborted';
            break;
          }

          switch (message.type) {
            case 'user': {
              const userMsg = message as import('@zerone-agent/agent-sdk').SDKUserMessage;
              if (!sdkUserIdCaptured && currentUserMessageId && userMsg.uuid) {
                sdkUserIdCaptured = true;
                try {
                  updateMessageSdkId(currentUserMessageId, userMsg.uuid);
                } catch (e) {
                  console.warn('[agent-client] Failed to persist sdk_message_id', e);
                }
              }
              break;
            }

            case 'assistant': {
              const assistantMsg = message as import('@zerone-agent/agent-sdk').SDKAssistantMessage;
              if (assistantMsg.uuid) {
                try {
                  controller.enqueue({
                    type: 'assistant_uuid',
                    data: assistantMsg.uuid,
                  });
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
                message as import('@zerone-agent/agent-sdk').SDKToolResultMessage,
                streamCtx,
              );
              pendingToolUseIds.delete(
                (message as import('@zerone-agent/agent-sdk').SDKToolResultMessage).result.tool_use_id,
              );
              if (pendingToolUseIds.size === 0 && onSafeBoundary?.('tool_results_complete')) {
                abortController?.abort(new Error('Steered by queued user message'));
                break streamLoop;
              }
              break;
            }

            case 'partial_message': {
              const boundary = partialMessageHandler(
                message as import('@zerone-agent/agent-sdk').SDKPartialMessage,
                streamCtx,
              );
              if (boundary && onSafeBoundary?.(boundary)) {
                abortController?.abort(new Error('Steered by queued user message'));
                // Let the SDK generator resume once after abort so it can fold
                // the streamed thinking chunks into its persisted history.
              }
              break;
            }

            case 'subagent': {
              subagentHandler(message as import('@zerone-agent/agent-sdk').SDKSubagentMessage, streamCtx);
              break;
            }

            case 'compact': {
              compactHandler(message, streamCtx);
              break;
            }

            case 'system': {
              systemHandler(message, streamCtx);
              break;
            }

            case 'result': {
              resultHandler(message as import('@zerone-agent/agent-sdk').SDKResultMessage, streamCtx);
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
          controller.enqueue({ type: 'done', data: '' });
          controller.close();
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          sessionOutcome = 'aborted';
          console.info('[agent-client] Stream aborted by client (stop button)');
          if (!forceClosed) {
            try { controller.enqueue({ type: 'done', data: '' }); } catch {}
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
          sessionOutcome = 'aborted';
          console.info('[agent-client] Stream aborted (detected via signal or message)');
          if (!forceClosed) {
            try { controller.enqueue({ type: 'done', data: '' }); } catch {}
            try { controller.close(); } catch {}
          }
          return;
        }
        if (sessionId && wasSessionInterrupted(sessionId)) {
          sessionOutcome = 'interrupted';
          clearSessionInterrupted(sessionId);
          console.info('[agent-client] Stream interrupted via interrupt API (stop button)');
          if (!forceClosed) {
            try { controller.enqueue({ type: 'done', data: '' }); } catch {}
            try { controller.close(); } catch {}
          }
          return;
        }

        const rawMessage = error instanceof Error ? error.message : 'Unknown error';
        sessionOutcome = 'error';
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
          controller.enqueue({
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
          });
          controller.enqueue({ type: 'done', data: '' });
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
        if (sessionStartedAt !== null) {
          diagnosticLog.info('session.end', {
            sessionId,
            outcome: sessionOutcome,
            durationMs: Date.now() - sessionStartedAt,
          });
        }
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
