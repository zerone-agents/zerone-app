import { createAgent } from '@zerone-agent/agent-sdk';
import { createAppSessionRuntime, runBackgroundAgent, type SessionRuntime } from './session-store/runtime';
import { createSdkDiagnostics } from './agent-client/diagnostics';
import type { Agent } from '@zerone-agent/agent-sdk';
import { FileMemoryProvider, type MemoryChangedEvent } from './memory/file-provider';
import { createSessionSearchTool } from './memory/session-search-tool';
import { MemorySummary } from './memory/summary';
import { readMemorySettings, resolveMemoryModel } from './memory/settings';
import { getMemoryService, memoryEvents, restrictMemoryService, promoteWorkspaceMemory, resumeWorkspacePromotions } from './memory/service';
import type { AgentRuntimeEvent, AgentStreamOptions } from '@/types';
import { isImageFile } from '@/types';
import { createSessionBoundCronService } from './cron/session-cron-service';
import { currentOwnerAccountId, effectiveSessionWorkspace } from './cron/owner-context';
import { registerConversation, unregisterConversation, markSessionInterrupted, wasSessionInterrupted, clearSessionInterrupted, getInterruptedTimestamp } from './conversation-registry';
import { setCachedMcpStatus } from './agent-sdk-capabilities';
import { getAllSessions, getDb } from './db';
import { createCanUseToolHandler, SessionApprovedRegistry } from './permission-policy';
import { rejectPendingQuestionsForSession } from './question-registry';
import { resolveForAgentRuntime } from './provider-resolver';
import { notifyPermissionRequest } from './telegram-bot';
import { classifyError, classifyPersistenceError, serializeClassifiedError } from './error-classifier';
import { createDiagnosticLogger } from './diagnostic-log';
import { DreamScheduler, DEFAULT_GLOBAL_DREAM_PROMPT } from './dreaming';
import type { PreparedSkillQuery } from './skill-resolver';
import { resolveAgentStreamConfig } from './agent-client/resolve-config';
import { resolveAgentRuntimeSnapshot } from './agent-runtime-snapshot';
import { computeCurrentSkillsDigest } from './agent-client/skill-binding-digest';
import { buildFinalPrompt } from './agent-client/build-prompt';
import { createAgentToolServices, createAskUserHandler } from './agent-client/tool-services';
import { installRequestGuard, installToolResultProjection, ToolResultProjectionBlockedError } from './agent-client/tool-result-projection';
import { installSubagentToolGuards } from './agent-client/subagent-tool-guard';
import { isGenerationStopRequested, isOwnerInstructionStillCurrent, readGenerationRow, resolveBoundContinuationConfig, resolveBoundOrdinaryConfig } from './continuation-guards';
import { recordSessionError } from './session-store/events';
import { hasCommittedModelOrToolOutput } from './session-store/generation';
import { installDevLlmRequestTrace, traceLlmRequestSession } from './agent-client/llm-request-trace';
import {
  assistantHandler,
  consumeToolResultCount,
  recordAssistantToolUseCounts,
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
      return runBackgroundAgent({ kind: 'chat', appSessionId: context.sessionId }, {
        logger: createSdkDiagnostics(),
        apiKey: resolved.provider?.api_key ?? undefined,
        baseURL: resolved.provider?.base_url ?? undefined,
        apiType: resolved.apiType,
        model: resolved.model,
        cwd: context.workspace,
        settingSources: [],
        autoDiscoverSkills: false,
        permissionMode: 'bypassPermissions',
        customTools: context.tools,
        memoryService,
        agent: {
          description: 'Workspace memory summarizer',
          prompt: systemPrompt,
          capabilities: { allowedTools: context.allowedTools, skills: [] },
          maxTurns: 10,
        },
      }, userPrompt, { abortSignal: combineAbortSignals(options?.abortSignal, BACKGROUND_AGENT_TIMEOUT_MS) });
    },
    getSessions: () => getAllSessions(),
    getLatestMessage: (sessionId) => summaryMemoryProvider.getLatestMessage(sessionId),
    getRecentMessages: (sessionId, afterTime) => summaryMemoryProvider.getMessagesAfterTime(sessionId, afterTime),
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
      return runBackgroundAgent({ kind: 'system', name: 'dreaming' }, {
        logger: createSdkDiagnostics(),
        apiKey: resolved.provider?.api_key ?? undefined,
        baseURL: resolved.provider?.base_url ?? undefined,
        apiType: resolved.apiType,
        model: resolved.model,
        permissionMode: 'bypassPermissions',
        settingSources: [],
        autoDiscoverSkills: false,
        cwd: options?.workspace ?? process.cwd(),
        memoryService,
        agent: {
          description: 'Global memory dreaming agent',
          prompt: systemPrompt,
          capabilities: { allowedTools: ['Memory', 'MemorySearch'], skills: [] },
          maxTurns: 20,
        },
      }, userPrompt, { abortSignal: combineAbortSignals(options?.abortSignal, BACKGROUND_AGENT_TIMEOUT_MS) });
    },
    getRecentMessages: (limit) => dreamingMemoryProvider.getRecentMessages(limit),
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

export function streamChat(options: AgentStreamOptions, prepared?: PreparedSkillQuery): ReadableStream<AgentRuntimeEvent> {
  const {
    prompt,
    sessionId,
    abortController,
    files,
    onRuntimeStatusChange,
    onSafeBoundary,
    effort,
  } = options;

  return new ReadableStream<AgentRuntimeEvent>({
    async start(controller) {
      let sdkAgent: Agent | null = null;
      let sessionRuntime: SessionRuntime | undefined;
      let receivedModelOutput = false;
      let conversationRegistered = false;
      let forceClosed = false;
      let interruptCheckInterval: ReturnType<typeof setInterval> | undefined;
      let stopIntentPollInterval: ReturnType<typeof setInterval> | undefined;
      let sessionStartedAt: number | null = null;
      let sessionOutcome: 'completed' | 'aborted' | 'interrupted' | 'error' = 'completed';

      const onMemoryChanged = (event: MemoryChangedEvent) => {
        const targetLabel = event.target === 'memory' ? '长期记忆' : '用户画像';
        const actionLabel = event.action === 'add' ? '已记住'
          : event.action === 'replace' ? '已更新'
          : '已遗忘';
        if (forceClosed) return;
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
        if (!forceClosed) controller.enqueue(event);
      };

      let resolved: (Awaited<ReturnType<typeof resolveAgentStreamConfig>>)['resolved'] | undefined;
      try {
        // ── Step 1: Resolve config ──
        const requestMemoryProvider = new FileMemoryProvider(undefined, {
          footprintSource: 'session',
          events: sharedMemoryEvents,
          sessionId,
        });
        const config = await resolveAgentStreamConfig(options, requestMemoryProvider, enqueue, prepared);
        const { agentOptions, resolvedWorkingDirectory, skipPermissions, telegramOpts } = config;
        if (!options.generationId) throw new Error('Agent generation identity is required');
        const generationId = options.generationId;
        const isContinuation = options.continuationReminder !== undefined;
        const isStopRequested = () => isGenerationStopRequested(getDb(), sessionId, generationId);
        const rejectContinuationClaim = (code: string) => {
          if (!isContinuation || receivedModelOutput) return;
          try {
            const db = getDb();
            // Once C has actually committed SDK operations, a later session or
            // binding refusal must not be settled through the lossy pre-start
            // refusal path. Keep the claim/journals available for normal
            // handoff (records + commit_token) instead of rewriting C to an
            // operation-free reconciled child.
            const hasCommittedOperations = hasCommittedModelOrToolOutput(db, { appSessionId: sessionId, generationId });
            if (hasCommittedOperations) return;
            db.prepare(`UPDATE session_continue_claims
              SET status='rejected', reject_reason=?, updated_at=?
              WHERE session_id=? AND child_generation_id=? AND status IN ('claimed','dispatched')`)
              .run(code.toLowerCase(), Date.now(), sessionId, generationId);
          } catch { /* claim retry still fails closed on C evidence */ }
        };
        const assertOwnerInstruction = () => {
          if (!isContinuation) return;
          if (!isOwnerInstructionStillCurrent(getDb(), sessionId, generationId)) {
            throw Object.assign(new Error('NEWER_USER_INSTRUCTION_MANUAL_REQUIRED: newer user instruction on effective branch'), {
              code: 'NEWER_USER_INSTRUCTION_MANUAL_REQUIRED',
            });
          }
        };
        const assertBoundContinuationCurrent = () => {
          const db = getDb();
          const row = readGenerationRow(db, sessionId, generationId);
          if (!row) {
            rejectContinuationClaim('PARENT_NOT_FOUND');
            throw Object.assign(new Error('CONTINUATION_GENERATION_MISSING'), { code: 'PARENT_NOT_FOUND' });
          }
          // Re-resolve continuation provider/model/cwd/agent/branch/session
          // lifecycle binding from SQLite-fresh state at the root lease and
          // before every outbound call. The outbound fetch guard also runs
          // this before SDK-internal image-retry HTTP requests.
          const bound = resolveBoundContinuationConfig(db, sessionId, row);
          if (!bound.ok) {
            rejectContinuationClaim(bound.code);
            throw Object.assign(new Error(`${bound.code}: ${bound.message}`), { code: bound.code });
          }
        };
        const assertCurrentSkillBinding = async () => {
          const db = getDb();
          const currentRow = readGenerationRow(db, sessionId, generationId);
          const boundSkillDigest = currentRow?.bound_skill_digest;
          if (!boundSkillDigest) return;
          const boundAgentId = currentRow?.bound_agent_id || options.agentId || undefined;
          const runtimeConfig = boundAgentId
            ? resolveAgentRuntimeSnapshot(db, boundAgentId).runtimeConfig
            : undefined;
          // Always re-resolve the live filesystem + DB snapshot. A DB-only
          // fingerprint misses local/project skill body edits or uninstalls,
          // while unrelated skill-preference writes could accidentally refresh
          // a stale cached value and mask a disk change.
          const currentDigest = await computeCurrentSkillsDigest({
            cwd: resolvedWorkingDirectory.path,
            mainAgentId: boundAgentId,
            runtimeConfig,
          });
          if (currentDigest !== boundSkillDigest) {
            if (isContinuation) rejectContinuationClaim('BOUND_AGENT_CONFIG_CHANGED');
            throw Object.assign(
              new Error('BOUND_AGENT_CONFIG_CHANGED: current effective mounted skills differ from the registered binding digest'),
              { code: 'BOUND_AGENT_CONFIG_CHANGED' },
            );
          }
        };
        const assertBoundGenerationCurrent = async () => {
          await assertCurrentSkillBinding();
          if (isContinuation) {
            assertBoundContinuationCurrent();
            return;
          }
          const ordinary = resolveBoundOrdinaryConfig(getDb(), sessionId, generationId);
          if (!ordinary.ok) {
            throw Object.assign(new Error(`${ordinary.code}: ${ordinary.message}`), { code: ordinary.code });
          }
        };
        sessionRuntime = await createAppSessionRuntime(sessionId, generationId);
        // Root lease is now held: re-verify that B/config/branch/session drift
        // between CAS and lease acquisition is blocked before any model request.
        if (isContinuation) assertOwnerInstruction();
        await assertBoundGenerationCurrent();
        Object.assign(agentOptions, sessionRuntime.agentOptions);
        resolved = config.resolved;
        agentOptions.toolServices = createAgentToolServices(
          createAskUserHandler(sessionId, enqueue),
        );
        const boundSessionRow = getDb().prepare('SELECT sdk_cwd, working_directory, workspace_directory FROM chat_sessions WHERE id = ?')
          .get(sessionId) as { sdk_cwd?: string | null; working_directory?: string | null; workspace_directory?: string | null } | undefined;
        agentOptions.cronService = createSessionBoundCronService({
          sessionId,
          generationId,
          accountId: currentOwnerAccountId(),
          workspace: (boundSessionRow ? effectiveSessionWorkspace(boundSessionRow) : '') || resolvedWorkingDirectory.path,
          allowCreate: !options.cronOrigin,
        });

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
        const finalPrompt = isContinuation ? '' : await buildFinalPrompt({
          prompt,
          files,
          imageAgentMode: options.imageAgentMode,
          useHistory: false,
          workingDirectory: resolvedWorkingDirectory.path,
        });
        // Apply durable stop-intent checks to ordinary turns and continuations
        // alike. Cross-process /interrupt may not reach our local registry, so
        // G's persisted stop_intent must block tool execution (Write/Edit/etc.).
        const guardToolExecution = async (): Promise<{ block: true; message: string } | undefined> => {
          try {
            if (isStopRequested()) {
              markSessionInterrupted(sessionId);
              if (!abortController?.signal.aborted) {
                abortController?.abort(new Error('Stopped by persisted user stop intent'));
              }
              void sdkAgent?.interrupt().catch(() => {});
              return { block: true, message: 'USER_STOPPED: user stop intent persisted before tool execution' };
            }
            assertOwnerInstruction();
            // Tool execution is an outbound side effect too: archive/delete,
            // provider/endpoint, expert binding or mounted-skill drift after
            // the in-flight model response must block the tool with zero writes.
            await assertBoundGenerationCurrent();
          } catch (error) {
            const code = (error as { code?: string })?.code;
            if (code === 'NEWER_USER_INSTRUCTION_MANUAL_REQUIRED') {
              if (!abortController?.signal.aborted) abortController?.abort(error);
              return { block: true, message: 'NEWER_USER_INSTRUCTION_MANUAL_REQUIRED' };
            }
            if (code && (code === 'SESSION_FORBIDDEN' || code === 'SESSION_NOT_FOUND'
              || code === 'PARENT_NOT_FOUND' || code === 'PARENT_BRANCH_CHANGED_MANUAL_REQUIRED'
              || code.startsWith('BOUND_'))) {
              // Let the SDK record the blocked tool_result pair (keeping the
              // transcript valid) without executing the tool. The very next
              // outbound request guard still refuses network access for this
              // lifecycle/binding refusal, so zero further requests go out.
              return {
                block: true,
                message: error instanceof Error ? error.message : `TOOL_GUARD_BLOCKED: ${code}`,
              };
            }
            return { block: true, message: 'STOP_CHECK_FAILED: unable to verify persisted stop state before tool execution' };
          }
          return undefined;
        };
        const existingHooks = agentOptions.hooks;
        agentOptions.hooks = {
          ...(existingHooks ?? {}),
          PreToolUse: [
            ...(existingHooks?.PreToolUse ?? []),
            {
              hooks: [guardToolExecution],
            },
          ],
        };
        // Subagents re-check the same lifecycle/stop/binding guard before each
        // delegated tool call (Task/MultiTask child engines do not inherit hooks).
        installSubagentToolGuards(agentOptions, () => guardToolExecution());
        sdkAgent = createAgent(agentOptions);
        if (isContinuation) {
          const installed = installToolResultProjection(sdkAgent, {
            beforeRequest: async () => {
              if (isStopRequested()) {
                markSessionInterrupted(sessionId);
                if (!abortController?.signal.aborted) {
                  abortController?.abort(new Error('Stopped by persisted user stop intent'));
                }
                throw Object.assign(new Error('CONTINUE_STOPPED: stop intent persisted before model request'), {
                  code: 'CONTINUE_STOPPED',
                });
              }
              // Executed before every outbound model request under the held SDK
              // root lease; B/config/branch/skill drift after CAS/lease cannot
              // join A's prompt or use the old resolved/mounted config.
              assertOwnerInstruction();
              await assertBoundGenerationCurrent();
            },
          });
          if (!installed) {
            throw Object.assign(new Error('CONTINUATION_PROJECTION_UNAVAILABLE: tool-result projection could not be installed'), {
              code: 'CONTINUATION_PROJECTION_UNAVAILABLE',
            });
          }
        } else {
          // Ordinary turns must also observe durable cross-process stops and
          // re-verify their frozen provider/preset/session binding
          // before every actual outbound request (including later tool rounds
          // and SDK-internal image fallback retries).
          const installed = installRequestGuard(sdkAgent, async () => {
            if (isStopRequested()) {
              markSessionInterrupted(sessionId);
              if (!abortController?.signal.aborted) {
                abortController?.abort(new Error('Stopped by persisted user stop intent'));
              }
              void sdkAgent?.interrupt().catch(() => {});
              throw Object.assign(new Error('CHAT_STOPPED: stop intent persisted before model request'), {
                code: 'CHAT_STOPPED_BEFORE_REQUEST',
              });
            }
            await assertBoundGenerationCurrent();
          });
          if (!installed) {
            throw Object.assign(new Error('CHAT_REQUEST_GUARD_UNAVAILABLE: pre-request stop guard could not be installed'), {
              code: 'CHAT_REQUEST_GUARD_UNAVAILABLE',
            });
          }
        }
        sessionRuntime.attach(sdkAgent);
        const activeAgent = sdkAgent;
        const pendingMcpStatus = Object.keys(agentOptions.mcpServers || {}).map((name) => ({
          name,
          status: 'pending',
          toolCount: 0,
        }));
        setCachedMcpStatus(resolved.provider?.id || '', pendingMcpStatus);
        registerConversation(sessionId, sdkAgent, sessionRuntime.close, () => sessionRuntime?.isStopped === true);
        conversationRegistered = true;

        // ── Step 4: Stream conversation ──
        sessionStartedAt = Date.now();
        diagnosticLog.info('session.start', {
          sessionId,
          sdkVersion: process.env.AGENT_SDK_VERSION || 'unknown',
        });
        // A stop that landed before SDK startup must produce zero model calls.
        if (abortController?.signal.aborted) {
          sessionOutcome = 'aborted';
          return;
        }
        if (isStopRequested()) {
          sessionOutcome = 'aborted';
          abortController?.abort(new Error('Stopped by persisted user stop intent'));
          return;
        }
        stopIntentPollInterval = setInterval(() => {
          try {
            if (!isStopRequested()) return;
            markSessionInterrupted(sessionId);
            if (!abortController?.signal.aborted) {
              abortController?.abort(new Error('Stopped by persisted user stop intent'));
            }
            // Cross-process stop: the holder must really interrupt its SDK
            // agent, not merely flip a local flag.
            void sdkAgent?.interrupt().catch(() => {});
          } catch { /* retry on next poll */ }
        }, 250);
        stopIntentPollInterval.unref?.();
        const conversation = traceLlmRequestSession(
          sessionId,
          isContinuation
            ? activeAgent.continueQuery({ reminder: options.continuationReminder })
            : activeAgent.query(finalPrompt),
        );

        let pendingToolUseCounts = new Map<string, number>();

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
          generationId: options.generationId,
          agentRef: { current: sdkAgent },
          agentOptions,
          providerId: resolved.provider?.id || '',
          telegramOpts,
          requestedModel: options.model,
        };

        await sessionRuntime.run(async () => {
        streamLoop: for await (const message of conversation) {
          if ((message as { type?: string }).type === 'assistant') receivedModelOutput = true;
          // Check durable stop intent before delivering the first packet and
          // subsequent model/tool packets (cross-process interrupts included).
          try {
            if (isStopRequested()) {
              sessionOutcome = 'aborted';
              if (!abortController?.signal.aborted) {
                abortController?.abort(new Error('Stopped by persisted user stop intent'));
              }
              void activeAgent.interrupt?.().catch(() => {});
              break streamLoop;
            }
          } catch { /* unreadable stop row must not bypass abort signal */ }
          if (abortController?.signal.aborted) {
            sessionOutcome = 'aborted';
            break;
          }

          switch (message.type) {
            case 'user': {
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
              pendingToolUseCounts = recordAssistantToolUseCounts(assistantMsg.message.content);
              if (pendingToolUseCounts.size === 0 && onSafeBoundary?.('assistant_complete')) {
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
              const toolUseId = (message as import('@zerone-agent/agent-sdk').SDKToolResultMessage).result.tool_use_id;
              if (consumeToolResultCount(pendingToolUseCounts, toolUseId) === 0 && onSafeBoundary?.('tool_results_complete')) {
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
        });

        if (sessionId && wasSessionInterrupted(sessionId)) {
          clearSessionInterrupted(sessionId);
        }

      } catch (error) {
        const errorCode = (error as { code?: string } | null)?.code;
        const finalizeRefusedGeneration = async (reasonCode: string) => {
          // Persist pre-start refusal before closing runtime; after model output
          // exists, normal settlement/handoff handles C instead.
          if (options.continuationReminder !== undefined && options.generationId && !receivedModelOutput) {
            try {
              getDb().prepare(`UPDATE session_continue_claims SET status='rejected', reject_reason=?, updated_at=?
                WHERE session_id=? AND child_generation_id=? AND status IN ('claimed','dispatched')`)
                .run(reasonCode.toLowerCase(), Date.now(), sessionId, options.generationId);
            } catch { /* collector/claim retry still fails closed on C evidence */ }
          }
          try { await sessionRuntime?.close(); } catch { /* best effort */ }
        };
        if (errorCode === 'NEWER_USER_INSTRUCTION_MANUAL_REQUIRED') {
          sessionOutcome = 'aborted';
          await finalizeRefusedGeneration('newer_user_instruction_manual_required');
          if (!abortController?.signal.aborted) abortController?.abort(error);
          return;
        }
        if (errorCode && (errorCode.startsWith('BOUND_') || errorCode === 'PARENT_BRANCH_CHANGED_MANUAL_REQUIRED'
          || errorCode === 'PARENT_NOT_FOUND' || errorCode === 'SESSION_FORBIDDEN'
          || errorCode === 'SESSION_NOT_FOUND' || errorCode === 'PARENT_STEER_PENDING_MANUAL_REQUIRED')) {
          // Lifecycle/config/branch drift detected after acceptance, at the root
          // lease, or mid-stream/before a retry: refuse without outbound calls
          // and finalize C locally at settlement (no commit/handoff).
          sessionOutcome = 'aborted';
          await finalizeRefusedGeneration(errorCode);
          if (!abortController?.signal.aborted) abortController?.abort(error);
          return;
        }
        if (errorCode === 'CHAT_STOPPED_BEFORE_REQUEST') {
          sessionOutcome = 'aborted';
          if (!abortController?.signal.aborted) abortController?.abort();
          return;
        }
        if (error instanceof ToolResultProjectionBlockedError || errorCode === 'CONTINUE_STOPPED') {
          sessionOutcome = 'aborted';
          abortController?.abort();
          return;
        }
        if (error instanceof DOMException && error.name === 'AbortError') {
          sessionOutcome = 'aborted';
          console.info('[agent-client] Stream aborted by client (stop button)');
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
          return;
        }
        if (sessionId && wasSessionInterrupted(sessionId)) {
          sessionOutcome = 'interrupted';
          clearSessionInterrupted(sessionId);
          console.info('[agent-client] Stream interrupted via interrupt API (stop button)');
          return;
        }

        const rawMessage = error instanceof Error ? error.message : 'Unknown error';
        sessionOutcome = 'error';
        try {
          if (sessionId && options.generationId) {
            recordSessionError(getDb(), sessionId, options.generationId, rawMessage);
          }
        } catch { /* best effort durable failure evidence */ }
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

        if (!forceClosed) {
          controller.enqueue({
            type: 'error',
            data: serializeClassifiedError(classified),
          });
        }

      } finally {
        try {
          if (conversationRegistered) await unregisterConversation(sessionId);
          else await sessionRuntime?.close();
        } catch (error) {
          sessionOutcome = 'error';
          diagnosticLog.error('session.persistence-failed', { sessionId, error: String(error) });
          if (!forceClosed) {
            controller.enqueue({ type: 'error', data: serializeClassifiedError(classifyPersistenceError(error)) });
          }
        }
        if (sessionStartedAt !== null) {
          diagnosticLog.info('session.end', {
            sessionId,
            outcome: sessionOutcome,
            durationMs: Date.now() - sessionStartedAt,
          });
        }
        if (interruptCheckInterval) clearInterval(interruptCheckInterval);
        if (stopIntentPollInterval) clearInterval(stopIntentPollInterval);
        if (sessionId) {
          clearSessionInterrupted(sessionId);
          rejectPendingQuestionsForSession(sessionId);
        }
        sharedMemoryEvents.off('memory-changed', onMemoryChanged);
        SessionApprovedRegistry.clear(sessionId);
        if (!forceClosed) {
          controller.enqueue({ type: 'done', data: '' });
          controller.close();
        }
      }
    },

    cancel() {
      abortController?.abort();
    },
  });
}
