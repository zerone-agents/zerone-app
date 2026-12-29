import type { AgentDefinition, AgentOptions } from '@zerone-agent/agent-sdk';
import { getContextWindowSize } from '@zerone-agent/agent-sdk';
import type { AgentRuntimeEvent, AgentStreamOptions } from '@/types';
import { getSetting } from '../db';
import { resolveForAgentRuntime } from '../provider-resolver';
import type { ResolvedProvider } from '../provider-resolver';
import { resolveWorkingDirectory } from '../working-directory';
import type { PreparedSkillQuery } from '../skill-resolver';
import { bindSkills, resolveSessionSkills, SDK_SKILL_DISCOVERY_OPTIONS } from './skill-adapter';
import { computeResolvedSkillsDigest } from './skill-binding-digest';
import { buildMcpConfigurationPromptBlock, loadMcpConfig, toSdkMcpConfig } from '../mcp-config';
import path from 'path';
import os from 'os';
import type { FileMemoryProvider } from '../memory/file-provider';
import { createSessionSearchTool } from '../memory/session-search-tool';
import { bindMemorySession, getMemoryService, restrictMemoryService } from '../memory/service';
import type { TelegramNotifyOptions } from '../telegram-bot';
import { buildToolSubprocessEnv } from '../tool-subprocess-env';
import { buildSkillConfigurationPromptBlock } from '../skill-configuration';
import { createSdkDiagnostics } from './diagnostics';
import { canDelegateToSubagents } from '../continuation-config';
import {
  resolveAgentConfig,
  resolveAgentRuntimeSnapshot,
  type PersistedAgentRuntimeConfig,
} from '../agent-runtime-snapshot';

const SUBAGENT_DISALLOWED_TOOLS = ['Task', 'MultiTask', 'AskUserQuestion', 'TodoWrite', 'Memory', 'MemorySearch', 'SessionSearch'];
const SUBAGENT_TODO_GUIDANCE = 'You are a spawned subagent. TodoWrite is not available to you. Do not call or try to discover TodoWrite, even if inherited instructions or skills ask you to use it. Organize your assigned work without TodoWrite and report progress and results to the parent agent; the parent manages the task list.';
export const MEMORY_AGENT_GUIDANCE = [
  'Memory records written by this app are limited to 500 weighted characters per record.',
  'ASCII characters count as 1; all other Unicode characters count as 2.',
  'Keep each record to one independently searchable idea in 1–3 sentences.',
  'Record only durable information with genuine future value; do not store activity logs, temporary status, or details that are cheap to rediscover.',
].join('\n');

export interface ResolvedAgentConfig {
  agentOptions: AgentOptions;
  shouldResume: boolean;
  resolvedWorkingDirectory: { path: string; source: string };
  resolved: ResolvedProvider;
  skipPermissions: boolean;
  telegramOpts: TelegramNotifyOptions;
  mountedSkillDigest: string;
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

export { resolveAgentConfig, resolveAgentRuntimeSnapshot };
export type { PersistedAgentRuntimeConfig };

export async function resolveAgentStreamConfig(
  options: AgentStreamOptions,
  memoryProvider: FileMemoryProvider,
  emitRuntimeEvent: (event: AgentRuntimeEvent) => void,
  prepared?: PreparedSkillQuery,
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
  const resolvedWorkingDirectory = prepared?.directory ?? resolveWorkingDirectory([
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
    ...SDK_SKILL_DISCOVERY_OPTIONS,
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

  const resolvedRemoteConfig = options.frozenAgentConfig ?? resolveAgentConfig(agentId);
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
    maxTurns: resolvedRemoteConfig?.maxTurns ?? 100,
  };

  let subagentDefinitions: Record<string, AgentDefinition> | undefined;
  if (canDelegateToSubagents(
    resolvedRemoteConfig?.allowedTools,
    resolvedRemoteConfig !== undefined,
  )) {
    const configuredSubagents = {
      ...(resolvedRemoteConfig?.subagentDefs ?? {}),
      ...normalizeSubagentDefinitions(subAgents),
    };
    subagentDefinitions = buildSubagentDefinitions(
      configuredSubagents,
      mainDefinition,
      agentId,
    );
  }

  const sessionSkills = await resolveSessionSkills({
    cwd: resolvedWorkingDirectory.path,
    mainAgentId: agentId,
    subagentIds: subagentDefinitions ? Object.keys(subagentDefinitions) : [],
    prepared,
  });
  bindSkills(mainDefinition, sessionSkills.mainSkills);
  agentOptions.agent = mainDefinition;

  if (subagentDefinitions) {
    for (const [id, definition] of Object.entries(subagentDefinitions)) {
      bindSkills(definition, sessionSkills.skillsForSubagent(id));
    }
    agentOptions.subAgents = subagentDefinitions;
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
    mountedSkillDigest: computeResolvedSkillsDigest({
      mainSkills: sessionSkills.mainSkills,
      skillsForSubagent: id => sessionSkills.skillsForSubagent(id),
      subagentIds: Object.keys(subagentDefinitions ?? {}),
    }),
  };
}

export function wrapMemorySnapshot(snapshot: string): string {
  if (!snapshot) return '';
  return snapshot.includes('<memories>') ? snapshot : `<memories>\n${snapshot}\n</memories>`;
}

export { bindSkills } from './skill-adapter';
export { canDelegateToSubagents };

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
