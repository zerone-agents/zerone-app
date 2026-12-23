import type { AgentDefinition, AgentOptions } from '@zerone-agent/agent-sdk';
import { defaultRegistry, filterSkillsByAllowlist, getContextWindowSize, loadSkillsFromFilesystem, SkillRegistry } from '@zerone-agent/agent-sdk';
import type { AgentRuntimeEvent, AgentStreamOptions } from '@/types';
import { addAgentSkill, getAgentConfig, getAgentSkills, getAllCloudSkills, getInstalledAgentSkills, getSetting } from '../db';
import { resolveForAgentRuntime } from '../provider-resolver';
import type { ResolvedProvider } from '../provider-resolver';
import { resolveWorkingDirectory } from '../working-directory';
import { skillInstallationName, toAvailableSkills } from '../skill-resolver';
import { buildMcpConfigurationPromptBlock, loadMcpConfig, toSdkMcpConfig } from '../mcp-config';
import path from 'path';
import os from 'os';
import type { FileMemoryProvider } from '../memory/file-provider';
import { createSessionSearchTool } from '../memory/session-search-tool';
import { bindMemorySession, getMemoryService, restrictMemoryService } from '../memory/service';
import type { TelegramNotifyOptions } from '../telegram-bot';
import { buildToolSubprocessEnv } from '../tool-subprocess-env';
import { buildSkillConfigurationPromptBlock, ensureSkillExample } from '../skill-configuration';
import { createSdkDiagnostics } from './diagnostics';

const SUBAGENT_DISALLOWED_TOOLS = ['Task', 'MultiTask', 'AskUserQuestion', 'TodoWrite', 'Memory', 'MemorySearch', 'SessionSearch'];
const SUBAGENT_TODO_GUIDANCE = 'You are a spawned subagent. TodoWrite is not available to you. Do not call or try to discover TodoWrite, even if inherited instructions or skills ask you to use it. Organize your assigned work without TodoWrite and report progress and results to the parent agent; the parent manages the task list.';
export const MEMORY_AGENT_GUIDANCE = [
  'Memory records written by this app are limited to 500 weighted characters per record.',
  'ASCII characters count as 1; all other Unicode characters count as 2.',
  'Keep each record to one independently searchable idea in 1–3 sentences.',
  'Record only durable information with genuine future value; do not store activity logs, temporary status, or details that are cheap to rediscover.',
].join('\n');
const SUBAGENT_DELEGATION_TOOLS = new Set(['Task', 'MultiTask']);

interface UserSkillDiscovery {
  installations: Map<string, string>; // SDK name to Agent setting key
  cloudNames: Set<string>;
  experts: Set<string>;
}

export function resolveAvailableSkills(
  agentId: string,
  discovered?: UserSkillDiscovery,
  defaultSkills?: unknown,
): string[] {
  let records = discovered
    ? getInstalledAgentSkills(agentId, discovered.installations, discovered.cloudNames)
    : getAgentSkills(agentId);
  if (discovered) {
    // A disabled record is an explicit choice. Only seed previously unknown names.
    const known = new Set(records.map(skill => skill.skillName));
    const missing = [...new Set(discovered.installations.values())].filter(name => !known.has(name) && (
      !discovered.experts.has(name) || (Array.isArray(defaultSkills) && defaultSkills.includes(name))
    ));
    if (missing.length) {
      for (const name of missing) addAgentSkill(agentId, name, true);
      // INSERT OR IGNORE preserves concurrent changes. Read back the winning state.
      records = getAgentSkills(agentId);
    }
  }
  const enabled = new Set(records.filter(skill => skill.enabled).map(skill => skill.skillName));
  if (!discovered) return toAvailableSkills([...enabled]);

  // Never let an old row for a declared name override its package setting.
  const available: string[] = [];
  for (const [sdkName, installation] of discovered.installations) {
    if (enabled.has(installation)) available.push(sdkName);
  }
  return toAvailableSkills(available);
}

export interface ResolvedAgentConfig {
  agentOptions: AgentOptions;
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

export function resolveAutoCompactionRetention(
  model: string | undefined,
  contextWindow: number | undefined,
): Pick<AgentOptions, 'autoCompactionProtectedQueries' | 'autoCompactionToolProtectedQueries'> {
  // Prefer the selected variant's window; otherwise match the SDK's fallback.
  const effectiveWindow = contextWindow ?? getContextWindowSize(model ?? 'claude-sonnet-4-6');
  const smallWindow = effectiveWindow < 1_000_000;
  return {
    autoCompactionProtectedQueries: smallWindow ? 2 : 4,
    autoCompactionToolProtectedQueries: smallWindow ? 1 : 2,
  };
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

export function resolveReasoningOptions(
  thinking: AgentStreamOptions['thinking'],
  effort: AgentStreamOptions['effort'],
  apiType: ResolvedProvider['apiType'],
): Pick<AgentOptions, 'thinking' | 'effort'> {
  if (effort) {
    return { effort };
  }
  if (!thinking) {
    return {};
  }
  if (thinking.type === 'adaptive') {
    return {
      thinking: apiType === 'anthropic-messages'
        ? { type: 'enabled', budgetTokens: 4000 }
        : { type: 'enabled' },
    };
  }
  return { thinking };
}

function resolveDbSubagentDefs(subagentIds: string[], discovered?: UserSkillDiscovery): Record<string, AgentDefinition> | undefined {
  const defs: Record<string, AgentDefinition> = {};
  for (const subId of subagentIds) {
    let sub: { id: string; config: unknown } | null | undefined;
    try {
      sub = getAgentConfig(subId);
    } catch {
      console.warn(`[agent-client] Error loading sub-agent "${subId}" — skipping`);
      continue;
    }
    if (!sub) {
      continue;
    }
    const cfg = sub.config as Record<string, unknown>;
    const desc = cfg.description as Record<string, string> | undefined;
    defs[sub.id] = {
      description: desc?.en || desc?.zh || sub.id,
      prompt: String(cfg.systemPrompt ?? ''),
      ...(Array.isArray(cfg.allowedTools) && (cfg.allowedTools as string[]).length > 0
        ? { capabilities: { allowedTools: cfg.allowedTools as string[] } }
        : {}),
      availableSkills: resolveAvailableSkills(sub.id, discovered, cfg.defaultSkills),
      ...(cfg.maxTurns ? { maxTurns: Number(cfg.maxTurns) } : {}),
    };
  }
  return Object.keys(defs).length > 0 ? defs : undefined;
}

interface PersistedAgentRuntimeConfig {
  defaultSkills?: unknown;
  description: string;
  systemPrompt: string;
  allowedTools: string[];
  permissionMode: string;
  maxTurns: number;
  subagentDefs?: Record<string, AgentDefinition>;
}

export function resolveAgentConfig(agentId: string | undefined, discovered?: UserSkillDiscovery): PersistedAgentRuntimeConfig | undefined {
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
  const desc = cfg.description as Record<string, string> | undefined;
  const allowedTools = Array.isArray(cfg.allowedTools) ? cfg.allowedTools as string[] : [];
  return {
    defaultSkills: cfg.defaultSkills,
    description: desc?.en || desc?.zh || String(cfg.title || agentId),
    systemPrompt: String(cfg.systemPrompt ?? ''),
    allowedTools,
    permissionMode: String(cfg.permissionMode ?? 'auto'),
    maxTurns: Number(cfg.maxTurns ?? 50),
    ...(Array.isArray(dbConfig.subagents) && dbConfig.subagents.length > 0
      ? { subagentDefs: resolveDbSubagentDefs(dbConfig.subagents, discovered) }
      : {}),
  };
}

export async function resolveAgentStreamConfig(
  options: AgentStreamOptions,
  memoryProvider: FileMemoryProvider,
  emitRuntimeEvent: (event: AgentRuntimeEvent) => void,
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
    subAgents,
    agentId,
  } = options;

  const resolved = resolveForAgentRuntime(options.provider, {
    providerId: options.providerId,
    sessionProviderId: options.sessionProviderId,
  });
  const resolvedWorkingDirectory = resolveWorkingDirectory([
    { path: workingDirectory, source: 'requested' },
  ]);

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

  const memoryService = await getMemoryService();
  const agentMemoryService = restrictMemoryService(
    memoryService,
    {},
    undefined,
    memoryProvider.getWorkspaceDir() ?? null,
    500,
  );
  const memorySession = await bindMemorySession({
    actor: 'session',
    sessionId,
    ...(memoryProvider.getWorkspaceDir() ? { workspace: memoryProvider.getWorkspaceDir() } : {}),
  });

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

  const agentOptions: AgentOptions = {
    logger: createSdkDiagnostics(),
    cwd: resolvedWorkingDirectory.path,
    abortController,
    permissionMode: permissionRuntime.permissionMode,
    settingSources: ['user', 'project'],
    apiKey: resolved.provider?.api_key ?? undefined,
    baseURL: resolved.provider?.base_url ?? undefined,
    apiType: resolved.apiType,
    model: currentModel,
    contextWindow,
    ...resolveAutoCompactionRetention(currentModel, contextWindow),
    includePartialMessages: true,
    agentId,
    customTools: [createSessionSearchTool(memoryProvider)],
    memoryService: agentMemoryService,
    toolEnv: buildToolSubprocessEnv(),
    toolEnvInherit: false,
  };

  agentOptions.extraUserSkillDirs = [
    path.join(os.homedir(), '.zerone', 'skills'),
  ];

  // Snapshot user skills before project overrides. Project skills stay scoped to cwd.
  const registry = new SkillRegistry(defaultRegistry);
  let discovered: UserSkillDiscovery | undefined;
  if (agentId) {
    await loadSkillsFromFilesystem(
      resolvedWorkingDirectory.path, ['user'], { extraUserSkillDirs: agentOptions.extraUserSkillDirs }, registry,
    );
    const cloud = getAllCloudSkills();
    const cloudNames = new Set(cloud.map(skill => skill.skillName));
    const installations = new Map<string, string>();
    for (const skill of registry.getAll()) {
      if (skill.source === 'user') installations.set(skill.name, skillInstallationName(skill, cloudNames));
    }
    discovered = {
      installations,
      cloudNames,
      experts: new Set(cloud.filter(skill => skill.type === 'expert').map(skill => skill.skillName)),
    };
  }
  const resolvedRemoteConfig = resolveAgentConfig(agentId, discovered);
  if (resolvedRemoteConfig && !skipPermissions && !permissionMode) {
    agentOptions.permissionMode = (resolvedRemoteConfig.permissionMode || 'auto') as AgentOptions['permissionMode'];
  }

  const loadedMcp = loadMcpConfig({
    projectDir: resolvedWorkingDirectory.path,
    resolveSetting: getSetting,
  });
  const sdkMcpServers = toSdkMcpConfig(loadedMcp.servers);
  if (Object.keys(sdkMcpServers).length > 0) {
    agentOptions.mcpServers = sdkMcpServers;
  }
  const mcpPromptBlock = buildMcpConfigurationPromptBlock(loadedMcp);
  try {
    ensureSkillExample();
  } catch (error) {
    console.warn('[agent-client] Failed to install skill example:', error);
  }
  const skillConfigurationPromptBlock = buildSkillConfigurationPromptBlock(resolvedWorkingDirectory.path);

  let memorySnapshot: string;
  try {
    memorySnapshot = await memorySession.renderContext();
  } catch (err) {
    console.warn('[agent-client] Failed to render memory snapshot, degrading to empty:', err);
    memorySnapshot = '';
  }
  const memoryPromptBlock = wrapMemorySnapshot(memorySnapshot);
  const appendedPrompt = [appendSystemPrompt, MEMORY_AGENT_GUIDANCE, skillConfigurationPromptBlock, mcpPromptBlock, memoryPromptBlock]
    .filter((part): part is string => !!part)
    .join('\n\n') || undefined;

  const mainDefinition: AgentDefinition = {
    description: resolvedRemoteConfig?.description || agentId || 'Main agent',
    prompt: resolvedRemoteConfig?.systemPrompt || '',
    appendPrompt: appendedPrompt,
    ...(resolvedRemoteConfig?.allowedTools.length
      ? { capabilities: { allowedTools: resolvedRemoteConfig.allowedTools } }
      : {}),
    ...(agentId
      ? { availableSkills: resolveAvailableSkills(agentId, discovered, resolvedRemoteConfig?.defaultSkills) }
      : {}),
    maxTurns: resolvedRemoteConfig?.maxTurns ?? 100,
  };
  agentOptions.agent = mainDefinition;

  if (canDelegateToSubagents(
    resolvedRemoteConfig?.allowedTools,
    resolvedRemoteConfig !== undefined,
  )) {
    const configuredSubagents = {
      ...(resolvedRemoteConfig?.subagentDefs ?? {}),
      ...normalizeSubagentDefinitions(subAgents),
    };
    const subagentDefinitions = buildSubagentDefinitions(
      configuredSubagents,
      mainDefinition,
      agentId,
    );
    if (subagentDefinitions) {
      await loadSkillsFromFilesystem(
        resolvedWorkingDirectory.path,
        discovered ? ['project'] : agentOptions.settingSources,
        { extraUserSkillDirs: agentOptions.extraUserSkillDirs },
        registry,
      );
      materializeSubagentSkills(subagentDefinitions, registry);
      agentOptions.subAgents = subagentDefinitions;
    }
  }
  Object.assign(agentOptions, resolveReasoningOptions(thinking, effort, resolved.apiType));
  if (outputFormat) {
    agentOptions.outputFormat = outputFormat;
  }
  const shouldResume = !!sdkSessionId;
  if (shouldResume) {
    emitRuntimeEvent({
      type: 'status',
      data: JSON.stringify({
        notification: true,
        title: 'Resuming session',
        message: 'Reconnecting to previous conversation...',
      }),
    });
    // The SQLite runtime decides resume from transcript existence, not cwd.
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

export function wrapMemorySnapshot(snapshot: string): string {
  if (!snapshot) return '';
  return snapshot.includes('<memories>') ? snapshot : `<memories>\n${snapshot}\n</memories>`;
}

export function materializeSubagentSkills(
  definitions: Record<string, AgentDefinition>,
  registry: SkillRegistry,
): void {
  for (const definition of Object.values(definitions)) {
    definition.capabilities = {
      ...definition.capabilities,
      skills: filterSkillsByAllowlist(registry.getUserInvocable(), definition.availableSkills),
    };
  }
}

export function canDelegateToSubagents(
  allowedTools: string[] | undefined,
  hasExplicitToolConfig: boolean,
): boolean {
  if (!hasExplicitToolConfig) return true;
  return allowedTools?.some((tool) => tool === '*' || [...SUBAGENT_DELEGATION_TOOLS].some(
    (name) => name === tool || (tool.endsWith('*') && name.startsWith(tool.slice(0, -1))),
  )) ?? false;
}

export function buildSubagentDefinitions(
  defs: Record<string, AgentDefinition>,
  mainDefinition: AgentDefinition,
  agentId?: string,
): Record<string, AgentDefinition> | undefined {
  const result: Record<string, AgentDefinition> = {};
  for (const [key, def] of Object.entries(defs)) {
    result[key] = applySubagentPolicy(def, mainDefinition.capabilities?.allowedTools);
  }

  if (agentId) {
    result[agentId] = applySubagentPolicy(mainDefinition, mainDefinition.capabilities?.allowedTools);
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

function normalizeSubagentDefinitions(
  defs: AgentStreamOptions['subAgents'],
): Record<string, AgentDefinition> {
  if (!defs) return {};
  return Object.fromEntries(
    Object.entries(defs).map(([name, { allowedTools, disallowedTools, ...definition }]) => [
      name,
      {
        ...definition,
        capabilities: { allowedTools, disallowedTools },
        prompt: definition.prompt ?? '',
      },
    ]),
  );
}

function applySubagentPolicy(
  definition: AgentDefinition,
  inheritedAllowedTools?: string[],
): AgentDefinition {
  return {
    ...definition,
    // The SDK appends this after inherited AGENTS.md instructions, including older defaults.
    appendPrompt: [definition.appendPrompt, SUBAGENT_TODO_GUIDANCE].filter(Boolean).join('\n\n'),
    capabilities: {
      ...definition.capabilities,
      ...(definition.capabilities?.allowedTools && definition.capabilities.allowedTools.length > 0
        ? {}
        : inheritedAllowedTools
          ? { allowedTools: inheritedAllowedTools }
          : {}),
      disallowedTools: [
        ...new Set([
          ...(definition.capabilities?.disallowedTools ?? []),
          ...SUBAGENT_DISALLOWED_TOOLS,
        ]),
      ],
    },
  };
}
