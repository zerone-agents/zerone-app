import type { AgentDefinition } from '@zerone-agent/agent-sdk';

export const SUBAGENT_DISALLOWED_TOOLS = ['Task', 'MultiTask', 'AskUserQuestion', 'TodoWrite', 'Memory', 'MemorySearch', 'SessionSearch'];
export const SUBAGENT_TODO_GUIDANCE = 'You are a spawned subagent. TodoWrite is not available to you. Do not call or try to discover TodoWrite, even if inherited instructions or skills ask you to use it. Organize your assigned work without TodoWrite and report progress and results to the parent agent; the parent manages the task list.';

export function applySubagentPolicy(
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
