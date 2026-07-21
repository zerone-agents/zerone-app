import type { RemoteAgent } from '@/types';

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
