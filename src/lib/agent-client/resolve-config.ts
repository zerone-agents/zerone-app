import type { AgentDefinition, AgentOptions, ToolDefinition } from '@zerone-agent/open-agent-sdk';
import { getAllBaseTools } from '@zerone-agent/open-agent-sdk';
import type { AgentStreamOptions, SSEEvent } from '@/types';
import { getAgentConfig, getSetting, updateSdkSessionId } from '../db';
import { resolveForAgentRuntime } from '../provider-resolver';
import type { ResolvedProvider } from '../provider-resolver';
import { resolveWorkingDirectory } from '../working-directory';
import { resolveSkills, toAllowedSkills } from '../skill-resolver';
import { buildMcpSystemPromptBlock, getZeroneProjectMcpPath, loadMcpConfig, toSdkMcpConfig } from '../mcp-config';
import path from 'path';
import os from 'os';
import type { FileMemoryProvider } from '../memory/file-provider';
import { createMemoryTool } from '../memory/memory-tool';
import { createSessionSearchTool } from '../memory/session-search-tool';
import { createMemorySearchTool } from '../memory/memory-search-tool';
import type { TelegramNotifyOptions } from '../telegram-bot';

const SUBAGENT_DISALLOWED_TOOLS = ['Memory', 'MemorySearch', 'SessionSearch'];

export function resolveAllowedSkills(agentId: string, cwd?: string): string[] {
  const allowedSkillNames = resolveSkills({ agentId, cwd }).filter(
    (skill) => skill.enabled || skill.source === 'project',
  ).map((skill) => skill.name);
  return toAllowedSkills(allowedSkillNames);
}

export interface ResolvedAgentConfig {
  agentOptions: AgentOptions & { contextWindow?: number };
  shouldResume: boolean;
  resolvedWorkingDirectory: { path: string; source: string };
  resolved: ResolvedProvider;
  skipPermissions: boolean;
  telegramOpts: TelegramNotifyOptions;
}

export function resolveSelectedModelContextWindow(
  availableModels: ResolvedProvider['availableModels'],
  model: string | undefined,
  selectionId: string | undefined,
): number | undefined {
  const selectedModel = selectionId
    ? availableModels.find((candidate) => (
      candidate.selectionId === selectionId && candidate.modelId === model
    ))
    : undefined;
  return selectedModel?.contextWindow
    ?? availableModels.find((candidate) => candidate.modelId === model)?.contextWindow;
}

export function resolvePermissionRuntimeConfig(
  globalSkip: boolean,
  bypassPermissions: boolean,
  requestedPermissionMode: AgentOptions['permissionMode'] | undefined,
): Pick<ResolvedAgentConfig, 'skipPermissions'> & { permissionMode: AgentOptions['permissionMode'] } {
  const skipPermissions = globalSkip || bypassPermissions;
  return {
    skipPermissions,
    permissionMode: skipPermissions ? 'bypassPermissions' : (requestedPermissionMode || 'auto'),
  };
}

function resolveDbSubagentDefs(subagentIds: string[], cwd?: string): Record<string, { description: string; prompt: string; tools?: string[]; skills?: string[]; maxTurns?: number }> | undefined {
  const defs: Record<string, { description: string; prompt: string; tools?: string[]; skills?: string[]; maxTurns?: number }> = {};
  for (const subId of subagentIds) {
    let sub: { id: string; config: unknown } | null | undefined;
    try {
      sub = getAgentConfig(subId);
    } catch {
      console.warn(`[agent-client] Error loading sub-agent "${subId}" — skipping`);
      continue;
    }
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
      skills: resolveAllowedSkills(sub.id, cwd),
      ...(cfg.maxTurns ? { maxTurns: Number(cfg.maxTurns) } : {}),
    };
  }
  return Object.keys(defs).length > 0 ? defs : undefined;
}

export function resolveAgentConfig(
  agentId: string | undefined,
  remoteAgentConfig: AgentStreamOptions['remoteAgentConfig'],
  cwd?: string,
): AgentStreamOptions['remoteAgentConfig'] | undefined {
  if (remoteAgentConfig) return remoteAgentConfig;
  if (!agentId) return undefined;
  let dbConfig: { config: unknown; subagents?: string[] } | null | undefined;
  try {
    dbConfig = getAgentConfig(agentId);
  } catch {
    console.warn(`[agent-client] Error loading agent "${agentId}" config from DB`);
    return undefined;
  }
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
      ? { subagentDefs: resolveDbSubagentDefs(dbConfig.subagents, cwd) }
      : {}),
  };
}

export async function resolveAgentStreamConfig(
  options: AgentStreamOptions,
  memoryProvider: FileMemoryProvider,
  emitSSE: (event: SSEEvent) => void,
): Promise<ResolvedAgentConfig> {
  const {
    sessionId,
    sdkSessionId,
    model,
    appendSystemPrompt,
    workingDirectory,
    abortController,
    permissionMode,
    thinking,
    effort,
    outputFormat,
    agents,
    agent,
    agentId,
  } = options;

  const resolved = resolveForAgentRuntime(options.provider, {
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

  const resolvedWorkingDirectory = resolveWorkingDirectory([
    { path: workingDirectory, source: 'requested' },
  ]);

  const resolvedRemoteConfig = resolveAgentConfig(
    agentId,
    options.remoteAgentConfig,
    resolvedWorkingDirectory.path,
  );

  if (workingDirectory && resolvedWorkingDirectory.source !== 'requested') {
    console.warn(
      `[agent-client] Working directory "${workingDirectory}" is unavailable, falling back to "${resolvedWorkingDirectory.path}"`,
    );
  }

  const isAutoWorkspace = /[\\/]\.zerone[\\/]workspace[\\/][a-f0-9]{32}$/i.test(resolvedWorkingDirectory.path);
  const isFilesystemRoot = resolvedWorkingDirectory.path === path.parse(resolvedWorkingDirectory.path).root;
  if (resolvedWorkingDirectory.source === 'requested' && !isAutoWorkspace && !isFilesystemRoot) {
    memoryProvider.setWorkspaceDir(resolvedWorkingDirectory.path);
  } else {
    memoryProvider.setWorkspaceDir(undefined);
  }

  const apiKey = resolved.provider?.api_key;
  if (!apiKey && !resolved.hasCredentials) {
    console.warn('[agent-client] No API key configured — proceeding without authentication. Some endpoints may reject the request.');
  }

  const globalSkip = getSetting('dangerously_skip_permissions') === 'true';
  const permissionRuntime = resolvePermissionRuntimeConfig(
    globalSkip,
    !!options.bypassPermissions,
    permissionMode as AgentOptions['permissionMode'] | undefined,
  );
  const { skipPermissions } = permissionRuntime;

  const currentModel = model || resolved.model;
  const contextWindow = resolveSelectedModelContextWindow(
    resolved.availableModels,
    currentModel,
    options.modelSelectionId,
  );

  const agentOptions: AgentOptions & { contextWindow?: number } = {
    cwd: resolvedWorkingDirectory.path,
    abortController,
    permissionMode: permissionRuntime.permissionMode,
    settingSources: ['user', 'project'] as AgentOptions['settingSources'],
    apiKey: resolved.provider?.api_key ?? undefined,
    baseURL: resolved.provider?.base_url ?? undefined,
    apiType: resolved.apiType,
    model: currentModel,
    contextWindow,
    includePartialMessages: true,
    maxTurns: 100,
    tools: buildToolPool(memoryProvider),
  };

  agentOptions.extraUserSkillDirs = [
    path.join(os.homedir(), '.zerone', 'skills'),
  ];
  agentOptions.extraProjectSkillDirs = [
    path.join(resolvedWorkingDirectory.path, '.zerone', 'skills'),
  ];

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
      agentOptions.agents = addSubagentDisallowedTools(remoteCfg.subagentDefs) as AgentOptions['agents'];
    }
  }

  if (agentId) {
    agentOptions.allowedSkills = resolveAllowedSkills(agentId, resolvedWorkingDirectory.path);
    console.log('[agent-client] skill-resolve:', {
      allowedSkills: agentOptions.allowedSkills,
    });
  }

  console.log('[mcp-load] context', {
    cwd: resolvedWorkingDirectory.path,
    settingsPath: path.join(os.homedir(), '.zerone', 'settings.json'),
    projectPath: getZeroneProjectMcpPath(resolvedWorkingDirectory.path),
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

  const skillDirsBlock = [
    'Skill directories:',
    `- Global: ${path.join(os.homedir(), '.openagent', 'skills')}`,
    `- Workspace: ${path.join(resolvedWorkingDirectory.path, '.zerone', 'skills')}`,
  ].join('\n');

  let memorySnapshot: string;
  try {
    memorySnapshot = await memoryProvider.renderSnapshot();
  } catch (err) {
    console.warn('[agent-client] Failed to render memory snapshot, degrading to empty:', err);
    memorySnapshot = '';
  }
  agentOptions.appendSystemPrompt = [appendSystemPrompt, memorySnapshot, mcpPromptBlock, skillDirsBlock]
    .filter((part): part is string => !!part)
    .join('\n\n') || undefined;
  console.log('[mcp-load] system prompt injection', {
    injected: !!mcpPromptBlock,
    serverCount: Object.keys(loadedMcp.servers).length,
    blockLength: mcpPromptBlock?.length || 0,
  });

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
  agentOptions.effort = effort || 'medium';
  if (outputFormat) {
    agentOptions.outputFormat = outputFormat;
  }
  if (agents) {
    agentOptions.agents = addSubagentDisallowedTools(agents) as AgentOptions['agents'];
  }
  if (agent) {
    agentOptions.agent = agent;
    agentOptions.agents = ensureSelfAgentDefinition(agentOptions, agentId);
  }

  let shouldResume = !!sdkSessionId;
  if (shouldResume && workingDirectory && resolvedWorkingDirectory.source !== 'requested') {
    console.warn(
      `[agent-client] Working directory "${workingDirectory}" does not exist, skipping resume`,
    );
    shouldResume = false;
    if (sessionId) {
      try { updateSdkSessionId(sessionId, ''); } catch { /* best effort */ }
    }
    emitSSE({
      type: 'status',
      data: JSON.stringify({
        _internal: true,
        resumeFallback: true,
        title: 'Session fallback',
        message: 'Original working directory no longer exists. Starting fresh conversation.',
      }),
    });
  }
  if (shouldResume) {
    emitSSE({
      type: 'status',
      data: JSON.stringify({
        notification: true,
        title: 'Resuming session',
        message: 'Reconnecting to previous conversation...',
      }),
    });
    agentOptions.resume = sdkSessionId;
  }

  const telegramOpts: TelegramNotifyOptions = {
    sessionId,
    sessionTitle: undefined,
    workingDirectory: resolvedWorkingDirectory.path,
  };

  return {
    agentOptions,
    shouldResume,
    resolvedWorkingDirectory,
    resolved,
    skipPermissions,
    telegramOpts,
  };
}

function ensureSelfAgentDefinition(
  options: AgentOptions & { contextWindow?: number },
  agentId?: string,
): Record<string, AgentDefinition> {
  const id = options.agent || 'general';
  const existing = options.agents?.[id];
  if (existing) {
    return { ...options.agents };
  }

  const resolvedAgentId = agentId || id;
  const dbConfig = getAgentConfig(resolvedAgentId);
  const cfg = dbConfig?.config as Record<string, unknown> | undefined;
  const desc = cfg?.description as Record<string, string> | undefined;
  const description = desc?.en || desc?.zh || String(cfg?.title || resolvedAgentId);

  const baseTools = options.allowedTools && options.allowedTools.length > 0
    ? options.allowedTools.filter((name) => !SUBAGENT_DISALLOWED_TOOLS.includes(name))
    : getAllBaseTools().map((t) => t.name).filter((name) => !SUBAGENT_DISALLOWED_TOOLS.includes(name));

  const selfDisallowed = options.disallowedTools && options.disallowedTools.length > 0
    ? [...new Set([...options.disallowedTools, ...SUBAGENT_DISALLOWED_TOOLS])]
    : SUBAGENT_DISALLOWED_TOOLS;

  return {
    ...(options.agents ?? {}),
    [id]: {
      description,
      prompt: typeof options.systemPrompt === 'string' ? options.systemPrompt : '',
      tools: baseTools,
      disallowedTools: selfDisallowed,
      ...(options.maxTurns ? { maxTurns: options.maxTurns } : {}),
      ...(options.allowedSkills && options.allowedSkills.length > 0 ? { skills: options.allowedSkills } : {}),
    },
  };
}

function buildToolPool(provider: FileMemoryProvider): ToolDefinition[] {
  return [...getAllBaseTools(), createMemoryTool(provider), createMemorySearchTool(provider), createSessionSearchTool(provider)];
}

function addSubagentDisallowedTools(
  defs: Record<string, { description: string; prompt?: string; tools?: string[]; disallowedTools?: string[]; [key: string]: unknown }>,
): Record<string, { description: string; prompt?: string; tools?: string[]; disallowedTools: string[]; [key: string]: unknown }> {
  const result: Record<string, { description: string; prompt?: string; tools?: string[]; disallowedTools: string[]; [key: string]: unknown }> = {};
  for (const [key, def] of Object.entries(defs)) {
    const existing = def.disallowedTools ?? [];
    const merged = [...new Set([...existing, ...SUBAGENT_DISALLOWED_TOOLS])];
    result[key] = { ...def, disallowedTools: merged };
  }
  return result;
}
