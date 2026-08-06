import type { RemoteAgent } from '@/types';

export function resolveNewChatAgentUrlSelection(
  explicitAgentId: string | null | undefined,
  lastAgentId: string | null | undefined,
): string | null {
  return explicitAgentId || lastAgentId || null;
}

export function getRemoteDefaultAgent(agents: RemoteAgent[]): RemoteAgent | null {
  return agents.find((agent) => agent.isDefault) ?? null;
}

export function getActivatedDefaultAgent(
  agents: RemoteAgent[],
  activationStates: Record<string, boolean>,
): RemoteAgent | null {
  const defaultAgent = getRemoteDefaultAgent(agents);
  return defaultAgent?.enabled && activationStates[defaultAgent.id] ? defaultAgent : null;
}

export function resolveRemoteAgentId(
  agents: RemoteAgent[],
  agentId: string | null | undefined,
): string | null {
  const selectedAgent = agentId ? agents.find((agent) => agent.id === agentId) : undefined;
  return selectedAgent?.id ?? getRemoteDefaultAgent(agents)?.id ?? null;
}

export function resolveNewChatAgentPreference(
  agents: RemoteAgent[],
  activationStates: Record<string, boolean>,
  explicitAgentId: string | null | undefined,
  lastAgentId: string | null | undefined,
): string | null {
  if (explicitAgentId) return explicitAgentId;
  if (!lastAgentId) return null;

  const lastAgent = agents.find((agent) => agent.id === lastAgentId);
  return lastAgent?.enabled && activationStates[lastAgent.id] ? lastAgent.id : null;
}
