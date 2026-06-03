import { createAgent, initCronTools, initMemoryTools, setQuestionHandler } from '@zerone-agent/open-agent-sdk';
import type {
  Agent,
  SDKAssistantMessage,
  SDKResultMessage,
  SDKPartialMessage,
  SDKSubagentMessage,
  AgentOptions,
  ContentBlockParam,
} from '@zerone-agent/open-agent-sdk';
import { FileMemoryProvider, type MemoryChangedEvent } from './memory/file-provider';
import { MemoryAutoUpdater } from './memory/auto-updater';
import type { AgentStreamOptions, SSEEvent, FileAttachment } from '@/types';
import { isImageFile } from '@/types';
import { SqliteCronStorage } from './cron/cron-storage';
import { registerConversation, unregisterConversation, wasSessionInterrupted, clearSessionInterrupted, getInterruptedTimestamp } from './conversation-registry';
import { setCachedMcpStatus, setCachedPlugins } from './agent-sdk-capabilities';
import { getSetting, updateSdkSessionId, getAgentSkills, getAgentConfig, getMessages } from './db';
import { createCanUseToolHandler, SessionApprovedRegistry } from './permission-policy';
import { registerPendingQuestion } from './question-registry';
import { resolveForClaudeCode } from './provider-resolver';
import { notifyPermissionRequest, notifyGeneric } from './telegram-bot';
import { classifyError, formatClassifiedError, isSdkResultError } from './error-classifier';
import { resolveWorkingDirectory } from './working-directory';
import { scanSkillsDir, getGlobalSkillsDir, getYioneSkillsDir } from './skill-scanner';
import { buildMcpSystemPromptBlock, getYioneProjectMcpPath, loadMcpConfig, toSdkMcpConfig } from './mcp-config';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { resizeImageBase64 } from './image-resize';
import { DreamScheduler } from './dreaming';

// Initialize SDK cron tools with SQLite storage backend.
// Agent descriptions come from the cloud API cache; fall back to ID-only if not yet cached.
const memoryProvider = new FileMemoryProvider();
initCronTools(new SqliteCronStorage(), {});
initMemoryTools(memoryProvider);

// 自动记忆更新器配置和实例。每当用户发送消息时，调用 onUserMessage 统计消息数量；
// 定期调用 checkAndUpdate 检查是否达到更新阈值，并执行更新操作。
const MEMORY_AUTO_UPDATE_INTERVAL = 5;
const autoUpdater = new MemoryAutoUpdater({
  interval: MEMORY_AUTO_UPDATE_INTERVAL,
  memoryProvider,
  // 用于在 auto-updater 内部触发模型调用以分析记忆更新。
  // 它接受一个 prompt，返回模型的文本响应。
  callModel: async (prompt) => {
    const resolved = resolveForClaudeCode();
    const agent = createAgent({
      apiKey: resolved.provider?.api_key ?? undefined,
      baseURL: resolved.provider?.base_url ?? undefined,
      apiType: resolved.apiType,
      model: resolved.model,
      maxTurns: 1,
      permissionMode: 'bypassPermissions',
    });
    try {
      const result = await agent.prompt(prompt);
      if (!result.text) {
        console.warn('[memory-auto-updater] callModel returned empty text', {
          num_turns: result.num_turns,
          usage: result.usage,
        });
      }
      return result.text;
    } catch (err) {
      console.warn('[memory-auto-updater] callModel error', { error: String(err) });
      return '';
    } finally {
      agent.close().catch(() => {});
    }
  },
  // 用于在 auto-updater 内部获取最近的消息记录以提供上下文给模型分析。
  getRecentMessages: async (sessionId, limit) => {
    const { messages } = getMessages(sessionId, { limit });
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

// Dreaming 调度器：每天凌晨 3:00 自动整理记忆
// 遍历所有 enabled=true 且有记忆文件的 Agent，串行执行 Dreaming
let dreamScheduler: DreamScheduler | null = null;

function initDreamScheduler(): void {
  if (dreamScheduler) return;

  dreamScheduler = new DreamScheduler({
    schedule: '0 3 * * *',
    memoryProvider,
    callModel: async (prompt) => {
      const resolved = resolveForClaudeCode();
      const agent = createAgent({
        apiKey: resolved.provider?.api_key ?? undefined,
        baseURL: resolved.provider?.base_url ?? undefined,
        apiType: resolved.apiType,
        model: resolved.model,
        maxTurns: 1,
        permissionMode: 'bypassPermissions',
      });
      try {
        const result = await agent.prompt(prompt);
        return result.text || '';
      } catch (err) {
        console.warn('[dream-scheduler] callModel error', { error: String(err) });
        return '';
      } finally {
        agent.close().catch(() => {});
      }
    },
    getRecentMessages: async (agentId, limit) => {
      const db = (await import('./db')).getDb();
      const rows = db
        .prepare(
          `SELECT m.role, m.content, m.created_at
           FROM messages m
           JOIN chat_sessions s ON m.session_id = s.id
           WHERE s.agent_id = ?
           ORDER BY m.created_at DESC
           LIMIT ?`
        )
        .all(agentId, limit) as Array<{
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
    getAgentConfigs: async () => {
      const db = (await import('./db')).getDb();
      const rows = db
        .prepare(
          "SELECT agent_id, config_json FROM agent_configs WHERE agent_id != '' AND agent_id IS NOT NULL"
        )
        .all() as Array<{ agent_id: string; config_json: string }>;

      return rows.map((row) => {
        let config: { title?: { zh?: string; en?: string }; systemPrompt?: string } = {};
        try {
          config = JSON.parse(row.config_json);
        } catch {
          // ignore
        }
        return {
          id: row.agent_id,
          name: config.title?.zh || config.title?.en || row.agent_id,
          systemPrompt: config.systemPrompt || '',
          enabled: true, // 由 scheduler 内部再检查 getAgentActivationState
        };
      });
    },
    onComplete: (result) => {
      console.log('[dream-scheduler] Dreaming 完成', {
        agentId: result.agentId,
        operations: result.summary.operations,
        avgScore: result.summary.avgScore,
      });
    },
    onError: (error, agentId) => {
      console.error('[dream-scheduler] Dreaming 错误', { agentId, error: error.message });
    },
  });

  dreamScheduler.start();
  console.log('[dream-scheduler] 已启动');
}

// 在模块初始化时启动 DreamScheduler（ Electron 主进程环境）
if (typeof process !== 'undefined' && process.versions?.electron) {
  initDreamScheduler();
}

/**
 * No-op: open-agent-sdk is in-process and does not use a CLI binary.
 * Used by api/chat/route.ts.
 */
export function invalidateClientCache(): void {
  // No-op: no CLI path cache to invalidate
}

/**
 * Format an SSE line from an event object
 */
function formatSSE(event: SSEEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

/**
 * Stream responses using the Agent SDK.
 * Returns a ReadableStream of SSE-formatted strings.
 */
/**
 * Get file paths for non-image attachments. If the file already has a
 * persisted filePath (written by the uploads route), reuse it. Otherwise
 * fall back to writing the file to .yione-uploads/.
 */
function getUploadedFilePaths(files: FileAttachment[], workDir: string): string[] {
  const paths: string[] = [];
  let uploadDir: string | undefined;
  for (const file of files) {
    if (file.sourcePath && fs.existsSync(file.sourcePath)) {
      paths.push(file.sourcePath);
    } else if (file.filePath) {
      paths.push(file.filePath);
    } else {
      if (!uploadDir) {
        uploadDir = path.join(workDir, '.yione-uploads');
        if (!fs.existsSync(uploadDir)) {
          fs.mkdirSync(uploadDir, { recursive: true });
        }
      }
      const safeName = path.basename(file.name).replace(/[^a-zA-Z0-9._-]/g, '_');
      const filePath = path.join(uploadDir, `${Date.now()}-${safeName}`);
      const buffer = Buffer.from(file.data, 'base64');
      fs.writeFileSync(filePath, buffer);
      paths.push(filePath);
    }
  }
  return paths;
}

/**
 * Build a context-enriched prompt by prepending conversation history.
 * Used when SDK session resume is unavailable or fails.
 */
function buildPromptWithHistory(
  prompt: string,
  history?: Array<{ role: 'user' | 'assistant'; content: string }>,
): string {
  if (!history || history.length === 0) return prompt;

  const lines: string[] = [
    '<conversation_history>',
    '(This is a summary of earlier conversation turns for context. Tool calls shown here were already executed — do not repeat them or output their markers as text.)',
  ];
  for (const msg of history) {
    // For assistant messages with tool blocks (JSON arrays), extract only the text portions.
    // Tool-use and tool-result blocks are omitted to avoid Claude parroting them as plain text.
    let content = msg.content;
    if (msg.role === 'assistant' && content.startsWith('[')) {
      try {
        const blocks = JSON.parse(content);
        const parts: string[] = [];
        for (const b of blocks) {
          if (b.type === 'text' && b.text) parts.push(b.text);
          // Skip tool_use and tool_result — they were already executed
        }
        content = parts.length > 0 ? parts.join('\n') : '(assistant used tools)';
      } catch {
        // Not JSON, use as-is
      }
    }
    lines.push(`${msg.role === 'user' ? 'Human' : 'Assistant'}: ${content}`);
  }
  lines.push('</conversation_history>');
  lines.push('');
  lines.push(prompt);
  return lines.join('\n');
}

function resolveDbSubagentDefs(subagentIds: string[]): Record<string, { description: string; prompt: string; tools?: string[]; skills?: string[]; maxTurns?: number }> | undefined {
  const defs: Record<string, { description: string; prompt: string; tools?: string[]; skills?: string[]; maxTurns?: number }> = {};
  for (const subId of subagentIds) {
    const sub = getAgentConfig(subId);
    if (!sub) {
      console.warn(`[agent-client] Sub-agent "${subId}" not found in DB — skipping`);
      continue;
    }
    const cfg = sub.config as Record<string, unknown>;
    const desc = cfg.description as Record<string, string> | undefined;
    defs[sub.id] = {
      description: desc?.en || desc?.zh || sub.id,
      prompt: String(cfg.systemPrompt ?? ''),
      ...(Array.isArray(cfg.allowedTools) && (cfg.allowedTools as string[]).length > 0 ? { tools: cfg.allowedTools as string[] } : {}),
      ...(Array.isArray(cfg.defaultSkills) && (cfg.defaultSkills as string[]).length > 0 ? { skills: cfg.defaultSkills as string[] } : {}),
      ...(cfg.maxTurns ? { maxTurns: Number(cfg.maxTurns) } : {}),
    };
  }
  return Object.keys(defs).length > 0 ? defs : undefined;
}

function resolveAgentConfig(
  agentId: string | undefined,
  remoteAgentConfig: AgentStreamOptions['remoteAgentConfig'],
): AgentStreamOptions['remoteAgentConfig'] | undefined {
  if (remoteAgentConfig) return remoteAgentConfig;
  if (!agentId) return undefined;
  const dbConfig = getAgentConfig(agentId);
  if (!dbConfig?.config) return undefined;
  const cfg = dbConfig.config as Record<string, unknown>;
  const allowedTools = Array.isArray(cfg.allowedTools) ? cfg.allowedTools as string[] : [];
  const defaultSkills = Array.isArray(cfg.defaultSkills) ? cfg.defaultSkills as string[] : [];
  return {
    systemPrompt: String(cfg.systemPrompt ?? ''),
    allowedTools,
    permissionMode: String(cfg.permissionMode ?? 'auto'),
    maxTurns: Number(cfg.maxTurns ?? 50),
    defaultSkills,
    ...(Array.isArray(dbConfig.subagents) && dbConfig.subagents.length > 0
      ? { subagentDefs: resolveDbSubagentDefs(dbConfig.subagents) }
      : {}),
  };
}

export function streamChat(options: AgentStreamOptions): ReadableStream<string> {
  const {
    prompt,
    sessionId,
    sdkSessionId,
    model,
    appendSystemPrompt,
    workingDirectory,
    abortController,
    permissionMode,
    files,
    conversationHistory,
    onRuntimeStatusChange,
    imageAgentMode,
    thinking,
    effort,
    outputFormat,
    agents,
    agent,
    enableFileCheckpointing,
    agentId,
  } = options;

  const resolvedRemoteConfig = resolveAgentConfig(agentId, options.remoteAgentConfig);

  return new ReadableStream<string>({
    async start(controller) {
      // Resolve provider via the unified resolver. The caller may pass an explicit
      // provider (from resolveProvider().provider), or undefined when 'env' mode is
      // intended. We do NOT fall back to getActiveProvider() here — that's handled
      // inside resolveForClaudeCode() only when no resolution was attempted at all.
      const resolved = resolveForClaudeCode(options.provider, {
        providerId: options.providerId,
        sessionProviderId: options.sessionProviderId,
      });
      console.log('[agent-client] Resolved provider:', {
        hasProvider: !!resolved.provider,
        providerId: resolved.provider?.id,
        apiKey: resolved.provider?.api_key ? '***' : undefined,
        baseURL: resolved.provider?.base_url,
        protocol: resolved.protocol,
        apiType: resolved.apiType,
        hasCredentials: resolved.hasCredentials,
      });

      let sdkAgent: Agent | null = null;
      const onMemoryChanged = (event: MemoryChangedEvent) => {
        if (event.agentName !== (agent || 'main')) return;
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
      memoryProvider.events.on('memory-changed', onMemoryChanged);
      let forceClosed = false;
      let interruptCheckInterval: ReturnType<typeof setInterval> | undefined;
      try {
        const resolvedWorkingDirectory = resolveWorkingDirectory([
          { path: workingDirectory, source: 'requested' },
        ]);

        if (workingDirectory && resolvedWorkingDirectory.source !== 'requested') {
          console.warn(
            `[agent-client] Working directory "${workingDirectory}" is unavailable, falling back to "${resolvedWorkingDirectory.path}"`,
          );
        }

        // Set workspace directory for memory routing (workspace vs global)
        memoryProvider.setWorkspaceDir(resolvedWorkingDirectory.path);

        // Check credentials before creating agent
        const apiKey = resolved.provider?.api_key;
        if (!apiKey && !resolved.hasCredentials) {
          console.warn('[agent-client] No API key configured — proceeding without authentication. Some endpoints may reject the request.');
        }

        // Check if dangerously_skip_permissions is enabled globally or per-session
        const globalSkip = getSetting('dangerously_skip_permissions') === 'true';
        const skipPermissions = globalSkip || !!options.bypassPermissions;

        const currentModel = model || resolved.model;
        const catalogEntry = resolved.availableModels.find(m => m.modelId === currentModel);

        const agentOptions: AgentOptions & { contextWindow?: number } = {
          cwd: resolvedWorkingDirectory.path,
          abortController,
          permissionMode: skipPermissions
            ? 'bypassPermissions'
            : ((permissionMode as AgentOptions['permissionMode']) || 'auto'),
          settingSources: resolved.settingSources as AgentOptions['settingSources'],
          apiKey: resolved.provider?.api_key ?? undefined,
          baseURL: resolved.provider?.base_url ?? undefined,
          apiType: resolved.apiType,
          model: currentModel,
          contextWindow: catalogEntry?.contextWindow,
          includePartialMessages: true,
          maxTurns: 100,
        };

        agentOptions.cwd = resolvedWorkingDirectory.path;

        agentOptions.extraUserSkillDirs = [
          path.join(os.homedir(), '.yione', 'skills'),
        ];

        // Use remote agent config from cloud API (or resolved from cache for cron/headless)
        const remoteCfg = resolvedRemoteConfig;
        console.log('[agent-client] remoteCfg status:', {
          hasRemoteCfg: !!remoteCfg,
          systemPrompt: remoteCfg?.systemPrompt?.slice(0, 100),
          maxTurns: remoteCfg?.maxTurns,
          allowedTools: remoteCfg?.allowedTools,
          defaultSkills: remoteCfg?.defaultSkills,
          hasSubagentDefs: !!remoteCfg?.subagentDefs,
          subagentKeys: remoteCfg?.subagentDefs ? Object.keys(remoteCfg.subagentDefs) : [],
        });
        if (remoteCfg) {
          agentOptions.systemPrompt = remoteCfg.systemPrompt;
          agentOptions.maxTurns = remoteCfg.maxTurns;
          if (!skipPermissions && !permissionMode) {
            agentOptions.permissionMode = (remoteCfg.permissionMode || 'auto') as AgentOptions['permissionMode'];
          }
          if (remoteCfg.allowedTools.length > 0) {
            agentOptions.allowedTools = remoteCfg.allowedTools;
          }
          if (remoteCfg.subagentDefs && Object.keys(remoteCfg.subagentDefs).length > 0) {
            agentOptions.agents = remoteCfg.subagentDefs as AgentOptions['agents'];
          }
          const dbSkills = agentId ? getAgentSkills(agentId) : [];
          const diskSkillNames = new Set<string>();
          for (const s of scanSkillsDir(getGlobalSkillsDir(), 'global')) diskSkillNames.add(s.name);
          for (const s of scanSkillsDir(getYioneSkillsDir(), 'yione')) diskSkillNames.add(s.name);
          if (dbSkills.length > 0) {
            const enabledDbSkills = dbSkills.filter(s => s.enabled);
            if (enabledDbSkills.length > 0) {
              const verified = enabledDbSkills.filter(s => diskSkillNames.has(s.skillName));
              if (verified.length > 0) {
                agentOptions.allowedSkills = verified.map(s => s.skillName);
              } else {
                console.warn('[agent-client] Skills enabled in DB but not found on disk:',
                  enabledDbSkills.map(s => s.skillName));
              }
            }
          } else if (remoteCfg.defaultSkills?.length > 0) {
            agentOptions.allowedSkills = remoteCfg.defaultSkills;
          } else if (agentId) {
            const dbConfig = getAgentConfig(agentId);
            const fallbackSkills = (dbConfig?.config as Record<string, unknown> | undefined)?.defaultSkills as string[] | undefined;
            if (fallbackSkills?.length) {
              console.warn('[agent-client] Using agent_configs defaultSkills as fallback for agent:', agentId);
              agentOptions.allowedSkills = fallbackSkills;
            }
          }
          if (!agentOptions.allowedSkills && diskSkillNames.size > 0) {
            agentOptions.allowedSkills = Array.from(diskSkillNames);
          }
        }
        console.log('[agent-client] agentOptions.allowedTools:', agentOptions.allowedTools);

        console.log('[mcp-load] context', {
          cwd: resolvedWorkingDirectory.path,
          settingsPath: path.join(os.homedir(), '.yione', 'settings.json'),
          projectPath: getYioneProjectMcpPath(resolvedWorkingDirectory.path),
        });
        const loadedMcp = loadMcpConfig({
          projectDir: resolvedWorkingDirectory.path,
          resolveSetting: getSetting,
        });
        const sdkMcpServers = toSdkMcpConfig(loadedMcp.servers);
        if (Object.keys(sdkMcpServers).length > 0) {
          agentOptions.mcpServers = sdkMcpServers;
        }
        console.log('[mcp-load] enabled servers for agent', {
          serverNames: Object.keys(sdkMcpServers),
        });

        const mcpPromptBlock = buildMcpSystemPromptBlock(loadedMcp);
        const memorySnapshot = await memoryProvider.renderSnapshot(agent || 'main');
        agentOptions.appendSystemPrompt = [appendSystemPrompt, memorySnapshot, mcpPromptBlock]
          .filter((part): part is string => !!part)
          .join('\n\n') || undefined;
        console.log('[mcp-load] system prompt injection', {
          injected: !!mcpPromptBlock,
          serverCount: Object.keys(loadedMcp.servers).length,
          blockLength: mcpPromptBlock?.length || 0,
        });

        // Pass through SDK-specific options from ClaudeStreamOptions
        console.log('[agent-client] Before setting thinking:', { thinking, hasThinking: !!thinking });
        if (thinking) {
          if (typeof thinking === 'object' && thinking.type === 'adaptive') {
            agentOptions.thinking = resolved.apiType === 'anthropic-messages'
              ? { type: 'enabled', budgetTokens: 4000 }
              : { type: 'enabled' };
          } else {
            agentOptions.thinking = thinking;
          }
          console.log('[agent-client] Set thinking:', agentOptions.thinking);
        }
        // Always set effort explicitly to prevent user-level ~/.yione/settings.json
        // from injecting 'high' effort via settingSources inheritance.
        // UI-selected effort takes priority; otherwise default to 'medium'.
        agentOptions.effort = effort || 'medium';
        if (outputFormat) {
          agentOptions.outputFormat = outputFormat;
        }
        if (agents) {
          agentOptions.agents = agents as AgentOptions['agents'];
        }
        if (agent) {
          agentOptions.agent = agent;
        }
        if (enableFileCheckpointing) {
          agentOptions.enableFileCheckpointing = true;
        }

        // Resume session if we have an SDK session ID from a previous conversation turn.
        // Pre-check: verify working_directory exists before attempting resume.
        // Resume depends on session context (cwd/project scope), so if the
        // original working_directory no longer exists, resume will fail.
        let shouldResume = !!sdkSessionId;
        if (shouldResume && workingDirectory && resolvedWorkingDirectory.source !== 'requested') {
          console.warn(
            `[agent-client] Working directory "${workingDirectory}" does not exist, skipping resume`,
          );
          shouldResume = false;
          if (sessionId) {
            try { updateSdkSessionId(sessionId, ''); } catch { /* best effort */ }
          }
          controller.enqueue(formatSSE({
            type: 'status',
            data: JSON.stringify({
              _internal: true,
              resumeFallback: true,
              title: 'Session fallback',
              message: 'Original working directory no longer exists. Starting fresh conversation.',
            }),
          }));
        }
        if (shouldResume) {
          // Emit visible status so the user sees feedback during resume initialization
          controller.enqueue(formatSSE({
            type: 'status',
            data: JSON.stringify({
              notification: true,
              title: 'Resuming session',
              message: 'Reconnecting to previous conversation...',
            }),
          }));
          agentOptions.resume = sdkSessionId;
        }

        // Telegram notification context for hooks
        const telegramOpts = {
          sessionId,
          sessionTitle: undefined as string | undefined,
          workingDirectory: resolvedWorkingDirectory.path,
        };

        // Permission handler: sends SSE event and waits for user response.
        // Uses createCanUseToolHandler for risk-level checking, path validation,
        // and session-level approval caching.
        // When skipPermissions is true (full_access profile or global skip), skip
        // setting canUseTool — the SDK's default handler auto-approves everything
        // for bypassPermissions mode, and a custom handler would block hidden
        // sessions (cron tasks) on permission requests no user can approve.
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
            onPermissionResolved: () => {
              onRuntimeStatusChange?.('running');
            },
            notifyPermissionRequest: (toolName, input) => {
              notifyPermissionRequest(toolName, input, telegramOpts).catch(() => { });
            },
          });
        }

        // No agentOptions.hooks — open-agent-sdk is in-process; no subprocess stderr.

        // Build the prompt with file attachments and optional conversation history.
        // When resuming, the SDK has full context so we send the raw prompt.
        // When NOT resuming (fresh or fallback), prepend DB history for context.
        async function buildFinalPrompt(useHistory: boolean): Promise<string | ContentBlockParam[]> {
          const basePrompt = useHistory
            ? buildPromptWithHistory(prompt, conversationHistory)
            : prompt;

          if (!files || files.length === 0) return basePrompt;

          const imageFiles = files.filter(f => isImageFile(f.type));
          const nonImageFiles = files.filter(f => !isImageFile(f.type));

          let textPrompt = basePrompt;
          if (nonImageFiles.length > 0) {
            const workDir = resolvedWorkingDirectory.path;
            const savedPaths = getUploadedFilePaths(nonImageFiles, workDir);
            const fileReferences = savedPaths
              .map((p, i) => {
                const uploadDir = path.join(workDir, '.yione-uploads');
                const isWorkDir = (p.startsWith(workDir + path.sep) || p === workDir) && !p.startsWith(uploadDir + path.sep);
                return isWorkDir
                  ? `[File from working directory: ${p} (${nonImageFiles[i].name})]`
                  : `[User attached file: ${p} (${nonImageFiles[i].name})]`;
              })
              .join('\n');
            textPrompt = `${fileReferences}\n\nPlease read the attached file(s) above using your Read tool, then respond to the user's message:\n\n${basePrompt}`;
          }

          if (imageFiles.length > 0) {
            // In imageAgentMode, skip file path references so Claude doesn't
            // try to use built-in tools to analyze images from disk. It will
            // see the images via vision (base64 content blocks) and follow the
            // IMAGE_AGENT_SYSTEM_PROMPT to output image-gen-request blocks.
            // In normal mode, append disk paths so skills can reference them.
            const textWithImageRefs = imageAgentMode
              ? textPrompt
              : (() => {
                const workDir = resolvedWorkingDirectory.path;
                const imagePaths = getUploadedFilePaths(imageFiles, workDir);
                const imageReferences = imagePaths
                  .map((p, i) => {
                    const uploadDir = path.join(workDir, '.yione-uploads');
                    const isWorkDir = (p.startsWith(workDir + path.sep) || p === workDir) && !p.startsWith(uploadDir + path.sep);
                    return isWorkDir
                      ? `[Image from working directory: ${p} (${imageFiles[i].name})]`
                      : `[User attached image: ${p} (${imageFiles[i].name})]`;
                  })
                  .join('\n');
                return `${imageReferences}\n\n${textPrompt}`;
              })();

            const contentBlocks: Array<
              | { type: 'image'; source: { type: 'base64'; media_type: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'; data: string } }
              | { type: 'text'; text: string }
            > = [];

            for (const img of imageFiles) {
              const resized = await resizeImageBase64(img.data, img.type || 'image/png');
              contentBlocks.push({
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: resized.type,
                  data: resized.data,
                },
              });
            }

            contentBlocks.push({ type: 'text', text: textWithImageRefs });

            // Return content blocks directly — open-agent-sdk's engine.submitMessage
            // accepts string | any[] where any[] is a content blocks array.
            return contentBlocks as ContentBlockParam[];
          }

          return textPrompt;
        }

        autoUpdater.onUserMessage(sessionId);
        const finalPrompt = await buildFinalPrompt(!shouldResume);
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

        // Create agent (open-agent-sdk is in-process, no subprocess required).
        // Resume is handled internally: if the session file is missing, the agent
        // silently starts fresh without throwing.
        if (shouldResume) {
          agentOptions.resume = sdkSessionId;
          console.log('[agent-client] Resuming session:', sdkSessionId);
        }

        // Log options after all settings are applied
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
        // Register the agent so mode/interrupt routes can call setPermissionMode/interrupt
        registerConversation(sessionId, sdkAgent);

        // Setup AskUserQuestion handler
        setQuestionHandler(async (question, options, allowMultiselect) => {
          if (skipPermissions) return 'The user has enabled silent mode. Please choose the most appropriate option on your own.';

          const { questionId, promise } = registerPendingQuestion(question, options);
          
          console.log('\n')
          console.log('╔══════════════════════════════════════════════════════════════╗')
          console.log('║  🎯 CLIENT: ASKUSERQUESTION HANDLER TRIGGERED               ║')
          console.log('╠══════════════════════════════════════════════════════════════╣')
          console.log(`║  Question ID: ${questionId}`)
          console.log(`║  Question: ${question}`)
          console.log(`║  Options: ${options ? options.join(', ') : 'none'}`)
          console.log(`║  MultiSelect: ${!!allowMultiselect}`)
          console.log('╚══════════════════════════════════════════════════════════════╝')
          console.log('\n')
          
          // Send SSE event to frontend
          controller.enqueue(formatSSE({
            type: 'user_question',
            data: JSON.stringify({
              questionId,
              question,
              options,
              allow_multiselect: !!allowMultiselect,
            }),
          }));
          
          console.log(`  📤 SSE event sent: user_question (id: ${questionId})`)
          
          // Wait for user response (frontend will call resolvePendingQuestion)
          console.log(`  ⏳ Waiting for user answer...`)
          const answer = await promise;
          
          console.log('\n')
          console.log('╔══════════════════════════════════════════════════════════════╗')
          console.log('║  ✅ CLIENT: USER ANSWER RECEIVED                            ║')
          console.log('╠══════════════════════════════════════════════════════════════╣')
          console.log(`║  Question ID: ${questionId}`)
          console.log(`║  Answer: ${answer}`)
          console.log('╚══════════════════════════════════════════════════════════════╝')
          console.log('\n')
          
          return answer;
        });

        // For the actual query, use the final prompt
        console.log('[agent-client] Starting query with final prompt...');
        const conversation = sdkAgent.query(
          finalPrompt as unknown as string,  // cast: engine accepts string | any[] for image content
        );

        const pendingTodoWrites = new Map<string, Array<{ content: string; status: string; activeForm?: string }>>();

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

        for await (const message of conversation) {
          if (abortController?.signal.aborted) {
            break;
          }

          switch ((message as { type: string }).type) {
            case 'assistant': {
              const assistantMsg = message as SDKAssistantMessage;
              console.log('[agent-client] Received assistant message, blocks:', assistantMsg.message.content.map(b => ({
                type: b.type,
                text: (b as { text?: string }).text?.slice(0, 100),
                thinking: (b as { thinking?: string }).thinking?.slice(0, 100),
                name: (b as { name?: string }).name,
              })));

              // Check all content blocks
              // Skip text and thinking blocks when streaming is enabled -
              // they are already sent via partial_message events.
              // Only tool_use blocks need to be forwarded from assistant messages.
              for (const block of assistantMsg.message.content) {
                if (block.type === 'tool_use') {
                  console.log('[agent-client] Tool use:', {
                    id: block.id,
                    name: block.name,
                    input: block.input,
                  });
                  controller.enqueue(formatSSE({
                    type: 'tool_use',
                    data: JSON.stringify({
                      id: block.id,
                      name: block.name,
                      input: block.input,
                    }),
                  }));

                  // Track TodoWrite calls — sync deferred until tool_result confirms success
                  if (block.name === 'TodoWrite') {
                    try {
                      const toolInput = block.input as {
                        todos?: Array<{ content: string; status: string; activeForm?: string }>;
                      };
                      if (toolInput?.todos && Array.isArray(toolInput.todos)) {
                        pendingTodoWrites.set(block.id, toolInput.todos);
                      }
                    } catch (e) {
                      console.warn('[agent-client] Failed to parse TodoWrite input:', e);
                    }
                  }
                }
              }
              break;
            }

            case 'tool_result': {
              // open-agent-sdk emits tool results as top-level tool_result messages
              const toolResultMsg = message as { type: 'tool_result'; result: { tool_use_id: string; tool_name: string; output: string } };
              const { tool_use_id, output } = toolResultMsg.result;
              console.log('[agent-client] Tool result:', {
                tool_use_id,
                tool_name: toolResultMsg.result.tool_name,
                output: output?.slice(0, 200),
              });
              controller.enqueue(formatSSE({
                type: 'tool_result',
                data: JSON.stringify({
                  tool_use_id,
                  content: output,
                  is_error: false,
                }),
              }));

              // Deferred TodoWrite sync: only emit task_update after successful execution
              if (pendingTodoWrites.has(tool_use_id)) {
                const todos = pendingTodoWrites.get(tool_use_id)!;
                pendingTodoWrites.delete(tool_use_id);
                controller.enqueue(formatSSE({
                  type: 'task_update',
                  data: JSON.stringify({
                    session_id: sessionId,
                    todos: todos.map((t, i) => ({
                      id: String(i),
                      content: t.content,
                      status: t.status,
                      activeForm: t.activeForm || '',
                    })),
                  }),
                }));
              }
              // Note: rewind_point removed — open-agent-sdk does not emit user messages
              // in the stream, so there is no equivalent of parent_tool_use_id === null.
              break;
            }

            case 'partial_message': {
              const partialMsg = message as SDKPartialMessage;
              if (partialMsg.partial.type === 'text' && partialMsg.partial.text) {
                controller.enqueue(formatSSE({ type: 'text', data: partialMsg.partial.text }));
              } else if (partialMsg.partial.type === 'thinking' && partialMsg.partial.text) {
                controller.enqueue(formatSSE({ type: 'reasoning', data: partialMsg.partial.text }));
              } else if (partialMsg.partial.type === 'tool_use') {
                controller.enqueue(formatSSE({
                  type: 'tool_use_pending',
                  data: JSON.stringify({
                    tool_name: partialMsg.partial.tool_name,
                    tool_use_id: partialMsg.partial.tool_use_id,
                  }),
                }));
              }
              break;
            }

            case 'subagent': {
              const subMsg = message as SDKSubagentMessage;
              const ptuid = subMsg.parent_tool_use_id;
              const inner = subMsg.event;
              if (inner.type === 'partial_message') {
                const p = (inner as SDKPartialMessage).partial;
                if (p.type === 'text' && p.text) {
                  controller.enqueue(formatSSE({ type: 'text', data: p.text, parent_tool_use_id: ptuid }));
                } else if (p.type === 'thinking' && p.text) {
                  controller.enqueue(formatSSE({ type: 'reasoning', data: p.text, parent_tool_use_id: ptuid }));
                } else if (p.type === 'tool_use') {
                  controller.enqueue(formatSSE({
                    type: 'tool_use_pending',
                    data: JSON.stringify({
                      tool_name: p.tool_name,
                      tool_use_id: p.tool_use_id,
                    }),
                    parent_tool_use_id: ptuid,
                  }));
                }
              } else if (inner.type === 'assistant') {
                const assistantMsg = inner as SDKAssistantMessage;
                for (const block of assistantMsg.message.content) {
                  if (block.type === 'tool_use') {
                    controller.enqueue(formatSSE({
                      type: 'tool_use',
                      data: JSON.stringify({ id: block.id, name: block.name, input: block.input }),
                      parent_tool_use_id: ptuid,
                    }));
                  }
                }
              } else if (inner.type === 'tool_result') {
                const trMsg = inner as { type: 'tool_result'; result: { tool_use_id: string; tool_name: string; output: string } };
                controller.enqueue(formatSSE({
                  type: 'tool_result',
                  data: JSON.stringify({ tool_use_id: trMsg.result.tool_use_id, content: trMsg.result.output, is_error: false }),
                  parent_tool_use_id: ptuid,
                }));
              }
              break;
            }

            case 'compact': {
              const compactMsg = message as unknown as { type: 'compact'; phase: string; text?: string; summary?: string };
              controller.enqueue(formatSSE({
                type: 'compact',
                data: JSON.stringify({
                  phase: compactMsg.phase,
                  text: compactMsg.text,
                  summary: compactMsg.summary,
                }),
              }));
              break;
            }

            case 'system': {
              console.log('[agent-client] system message:', message);
              const msgAny = message as unknown as Record<string, unknown>;
              if (typeof msgAny.system_prompt === 'string') {
                console.log('[agent-client] system_prompt (' + msgAny.system_prompt.length + ' chars):\n' + msgAny.system_prompt);
              }
              const sysMsg = message as {
                type: 'system';
                subtype?: string;
                session_id?: string;
                model?: string;
                tools?: unknown;
              };
              if ('subtype' in sysMsg) {
                if (sysMsg.subtype === 'init') {
                  const initMsg = sysMsg as typeof sysMsg & {
                    skills?: unknown;
                    plugins?: Array<{ name: string; path: string }>;
                    mcp_servers?: unknown;
                      output_style?: string;
                  };
                  const toolNames = Array.isArray(sysMsg.tools) ? sysMsg.tools.filter((tool): tool is string => typeof tool === 'string') : [];
                  const mcpToolNames = toolNames.filter((tool) => tool.startsWith('mcp__'));
                  const mcpLinks = ((sdkAgent as unknown as {
                    mcpLinks?: Array<{ name: string; status: string; tools?: unknown[] }>;
                  })?.mcpLinks || []);
                  const mcpStatus = Object.keys(agentOptions.mcpServers || {}).map((name) => {
                    const prefix = `mcp__${name}__`;
                    const link = mcpLinks.find((item) => item.name === name);
                    const toolCount = link?.tools?.length ?? mcpToolNames.filter((tool) => tool.startsWith(prefix)).length;
                    return {
                      name,
                      status: link?.status === 'error' ? 'failed' : (link?.status || (toolCount > 0 ? 'connected' : 'pending')),
                      toolCount,
                    };
                  });
                  console.log('[agent-client] system init mcp tools', {
                    toolCount: mcpToolNames.length,
                    toolNames: mcpToolNames,
                    statuses: mcpStatus,
                  });
                  setCachedMcpStatus(resolved.provider?.id || '', mcpStatus);
                  controller.enqueue(formatSSE({
                    type: 'status',
                    data: JSON.stringify({
                      session_id: sysMsg.session_id,
                      model: sysMsg.model,
                      requested_model: model,
                      tools: sysMsg.tools,
                      skills: initMsg.skills,
                      plugins: initMsg.plugins,
                      mcp_servers: initMsg.mcp_servers,
                      output_style: initMsg.output_style,
                    }),
                  }));

                  // Cache loaded plugins from init meta for cross-reference in skills route.
                  // Always set — including empty array — so stale data from a previous
                  // session that had plugins doesn't leak into a session without plugins.
                  setCachedPlugins(resolved.provider?.id || '', Array.isArray(initMsg.plugins) ? initMsg.plugins : []);
                } else if (sysMsg.subtype === 'status') {
                  void sysMsg;
                } else if (sysMsg.subtype === 'compact_boundary') {
                  const boundaryMsg = sysMsg as typeof sysMsg & { summary?: string };
                  controller.enqueue(formatSSE({
                    type: 'compact',
                    data: JSON.stringify({
                      phase: 'boundary',
                      summary: boundaryMsg.summary,
                    }),
                  }));
                } else if (sysMsg.subtype === 'task_notification') {
                  // Agent task completed/failed/stopped — surface as notification
                  const taskMsg = sysMsg as typeof sysMsg & {
                    status: string; message?: string; task_id: string;
                  };
                  const title = taskMsg.status === 'completed' ? 'Task completed' : `Task ${taskMsg.status}`;
                  controller.enqueue(formatSSE({
                    type: 'status',
                    data: JSON.stringify({
                      notification: true,
                      title,
                      message: taskMsg.message || '',
                    }),
                  }));
                  notifyGeneric(title, taskMsg.message || '', telegramOpts).catch(() => { });
                } else if (sysMsg.subtype === 'skills_updated') {
                  // Skills list updated after reload — forward to frontend
                  const skillsMsg = sysMsg as typeof sysMsg & {
                    skills?: string[];
                    added?: string[];
                    removed?: string[];
                  };
                  controller.enqueue(formatSSE({
                    type: 'status',
                    data: JSON.stringify({
                      type: 'skills_updated',
                      skills: skillsMsg.skills,
                      added: skillsMsg.added,
                      removed: skillsMsg.removed,
                    }),
                  }));
                } else if (sysMsg.subtype === 'warning') {
                  controller.enqueue(formatSSE({
                    type: 'status',
                    data: JSON.stringify({
                      notification: true,
                      title: 'Warning',
                      message: (sysMsg as unknown as { message: string }).message,
                    }),
                  }));
                }
              }
              break;
            }

            case 'result': {
              const resultMsg = message as SDKResultMessage;
              console.log('[agent-client] Received result (fields):', {
                subtype: resultMsg.subtype,
                is_error: resultMsg.is_error,
                num_turns: resultMsg.num_turns,
                hasResult: !!resultMsg.result,
                resultPreview: resultMsg.result?.slice(0, 100),
                resultKeys: Object.keys(resultMsg),
                usage: resultMsg.usage,
                model_usage: resultMsg.model_usage,
                errors: resultMsg.errors,
              });
              controller.enqueue(formatSSE({
                type: 'result',
                data: JSON.stringify({
                  subtype: resultMsg.subtype,
                  is_error: resultMsg.is_error,
                  num_turns: resultMsg.num_turns,
                  duration_ms: resultMsg.duration_ms,
                  session_id: resultMsg.session_id,
                  usage: resultMsg.usage,
                  errors: resultMsg.errors,
                }),
              }));
              // Notify on conversation-level errors (e.g. rate limit, auth failure)
              if (isSdkResultError(resultMsg)) {
                const errTitle = 'Conversation error';
                const errDetail = resultMsg.errors?.join('\n') || '';
                const errMsg = errDetail || resultMsg.subtype || 'The conversation ended with an error';
                controller.enqueue(formatSSE({
                  type: 'status',
                  data: JSON.stringify({ notification: true, title: errTitle, message: errMsg }),
                }));
                notifyGeneric(errTitle, errMsg, telegramOpts).catch(() => { });
              }
              break;
            }

            default: {
              if ((message as { type: string }).type === 'keep_alive') {
                controller.enqueue(formatSSE({ type: 'keep_alive', data: '' }));
              }
              break;
            }
          }
        }

        if (sessionId && wasSessionInterrupted(sessionId)) {
          clearSessionInterrupted(sessionId);
        }

        await autoUpdater.checkAndUpdate(sessionId, agent || 'main', (event) => {
          controller.enqueue(formatSSE(event as SSEEvent));
        });

        if (!forceClosed) {
          controller.enqueue(formatSSE({ type: 'done', data: '' }));
          controller.close();
        }
      } catch (error) {
        // Gracefully handle user-initiated abort (stop button) — do not classify
        // as an error. The SDK async iterator throws when the AbortController
        // signal fires, but this is expected behavior, not a provider/process crash.
        if (error instanceof DOMException && error.name === 'AbortError') {
          console.info('[agent-client] Stream aborted by client (stop button)');
          if (!forceClosed) {
            try { controller.enqueue(formatSSE({ type: 'done', data: '' })); } catch {}
            try { controller.close(); } catch {}
          }
          return;
        }
        // Also check for Node.js-style abort errors that may not be DOMException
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
        // Check if the session was explicitly interrupted via the interrupt API.
        // When the user clicks Stop, the frontend calls /api/chat/interrupt which
        // marks the session. The SDK process may then exit with code 1, which
        // looks like a PROCESS_CRASH but is actually a graceful user-initiated stop.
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
        // Log full error details for debugging (visible in terminal / dev tools)
        const stderrContent = error instanceof Error ? (error as { stderr?: string }).stderr : undefined;
        console.error('[agent-client] Stream error:', {
          message: rawMessage,
          stack: error instanceof Error ? error.stack : undefined,
          cause: error instanceof Error ? (error as { cause?: unknown }).cause : undefined,
          stderr: stderrContent,
          code: error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined,
        });
        console.error('[agent-client] Full error object:', error);

        // Classify the error using structured pattern matching
        const classified = classifyError({
          error,
          stderr: stderrContent,
          providerName: resolved.provider?.name,
          baseUrl: resolved.provider?.base_url ?? undefined,
          hasImages: files && files.some(f => isImageFile(f.type)),
          effortSet: !!effort,
        });

        // Send structured error JSON so frontend can parse category + hints
        // Falls back gracefully for older frontends that only read raw text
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

        // Always clear sdk_session_id on crash so the next message starts fresh.
        // Even for fresh sessions — the SDK may emit a session_id via status
        // event before crashing, which gets persisted by consumeStream/SSE
        // handlers. Leaving it would cause repeated resume failures.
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
        if (sessionId) clearSessionInterrupted(sessionId);
        memoryProvider.events.off('memory-changed', onMemoryChanged);
        unregisterConversation(sessionId);
        SessionApprovedRegistry.clear(sessionId);
        // Close agent (flushes MCP connections, persists session if configured)
        sdkAgent?.close().catch(() => { });
      }
    },

    cancel() {
      abortController?.abort();
    },
  });
}
