import type { RemoteAgent } from '@/types';

type AgentCacheGlobal = typeof globalThis & {
  __yione_agent_cache__?: RemoteAgent[];
};

function getCache(): RemoteAgent[] | undefined {
  return (globalThis as AgentCacheGlobal).__yione_agent_cache__;
}

export function setAgentCache(agents: RemoteAgent[]): void {
  (globalThis as AgentCacheGlobal).__yione_agent_cache__ = agents;
  console.log('[agent-config-cache] Cache updated:', agents.length, 'agents:', agents.map(a => a.id));
}

export function getCachedAgentById(id: string): RemoteAgent | undefined {
  return getCache()?.find(a => a.id === id);
}

export function getCachedAgentsList(): RemoteAgent[] {
  return getCache() ?? [];
}

export function resolveSubagentDefsFromCache(agent: RemoteAgent): Record<string, { description: string; prompt: string; tools?: string[]; skills?: string[]; maxTurns?: number }> | undefined {
  if (!agent.subagents || agent.subagents.length === 0) return undefined;
  const cache = getCache();
  if (!cache) return undefined;
  const defs: Record<string, { description: string; prompt: string; tools?: string[]; skills?: string[]; maxTurns?: number }> = {};
  for (const subId of agent.subagents) {
    const sub = cache.find(a => a.id === subId);
    if (!sub) continue;
    defs[sub.id] = {
      description: sub.config.description.en || sub.config.description.zh || sub.name,
      prompt: sub.config.systemPrompt,
      ...(sub.config.allowedTools.length > 0 ? { tools: sub.config.allowedTools } : {}),
      ...(sub.config.defaultSkills.length > 0 ? { skills: sub.config.defaultSkills } : {}),
      ...(sub.config.maxTurns ? { maxTurns: sub.config.maxTurns } : {}),
    };
  }
  return Object.keys(defs).length > 0 ? defs : undefined;
}
