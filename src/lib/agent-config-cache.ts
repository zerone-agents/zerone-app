import type { RemoteAgent } from '@/types';

type AgentCacheGlobal = typeof globalThis & {
  __zerone_agent_cache__?: RemoteAgent[];
};

function getCache(): RemoteAgent[] | undefined {
  return (globalThis as AgentCacheGlobal).__zerone_agent_cache__;
}

export function setAgentCache(agents: RemoteAgent[]): void {
  (globalThis as AgentCacheGlobal).__zerone_agent_cache__ = agents;
  console.log('[agent-config-cache] Cache updated:', agents.length, 'agents:', agents.map(a => a.id));
}

export function getCachedAgentById(id: string): RemoteAgent | undefined {
  return getCache()?.find(a => a.id === id);
}

export function getCachedAgentsList(): RemoteAgent[] {
  return getCache() ?? [];
}

