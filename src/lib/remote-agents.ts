'use client';

import type { RemoteAgent, AgentConfig, AgentManifestEntry } from '@/types';
import { ipcFetch } from '@/lib/ipc-fetch';

// ── Module-level cache ──

let agentsCache: RemoteAgent[] | null = null;
let manifestHash = ''; // Composite hash of all agent contentHashes
let lastFetchAt = 0;

// ── Helpers ──

function computeManifestHash(entries: AgentManifestEntry[]): string {
  return entries
    .map((e) => `${e.id}:${e.contentHash}`)
    .sort()
    .join('|');
}

// ── Public API ──

/** Fetch the lightweight manifest. Returns null on failure. */
export async function fetchAgentManifest(): Promise<AgentManifestEntry[] | null> {
  const json = await ipcFetch('/api/v1/agents/manifest') as Record<string, unknown> | null;
  if (!json) return null;
  const data = json.data as Record<string, unknown> | undefined;
  if (!json.success || !data?.agents) return null;
  const rawEntries = data.agents as Record<string, unknown>[];
  return rawEntries.map((e) => ({
    id: String(e.name ?? e.id ?? ''),
    contentHash: String(e.contentHash ?? ''),
  }));
}

/**
 * Normalize a raw backend agent object into the frontend RemoteAgent shape.
 * Backend returns `name` as identifier, `tools`/`skills` at top level, numeric `id`.
 */
function normalizeAgent(raw: Record<string, unknown>): RemoteAgent {
  const config = (raw.config ?? {}) as Record<string, unknown>;
  const title = (config.title ?? {}) as Record<string, string>;
  const description = (config.description ?? {}) as Record<string, string>;
  const name = String(raw.name ?? '');

  return {
    id: name,
    name,
    contentHash: String(raw.contentHash ?? ''),
    config: {
      systemPrompt: String(config.systemPrompt ?? ''),
      allowedTools: Array.isArray(raw.tools) ? (raw.tools as string[]) : Array.isArray(config.allowedTools) ? (config.allowedTools as string[]) : [],
      permissionMode: (config.permissionMode as AgentConfig['permissionMode']) ?? 'auto',
      maxTurns: Number(config.maxTurns ?? 50),
      defaultSkills: Array.isArray(raw.skills) ? (raw.skills as string[]) : Array.isArray(config.defaultSkills) ? (config.defaultSkills as string[]) : [],
      title: { zh: title.zh ?? name, en: title.en ?? title.zh ?? name },
      description: { zh: description.zh ?? '', en: description.en ?? description.zh ?? '' },
      iconName: String(config.iconName ?? ''),
      iconBgColor: String(config.iconBgColor ?? ''),
      iconColor: String(config.iconColor ?? ''),
    },
    subagents: Array.isArray(raw.subagents) ? (raw.subagents as string[]) : [],
    tools: Array.isArray(raw.tools) ? (raw.tools as string[]) : [],
    skills: Array.isArray(raw.skills) ? (raw.skills as string[]) : [],
    enabled: raw.enabled !== false,
    isDefault: raw.isDefault === true,
    createdAt: raw.createdAt as string | undefined,
    updatedAt: raw.updatedAt as string | undefined,
  };
}

/** Fetch all agents with full config. Returns null on failure. */
export async function fetchAllAgents(): Promise<RemoteAgent[] | null> {
  const json = await ipcFetch('/api/v1/agents') as Record<string, unknown> | null;
  if (!json) return null;
  const data = json.data as Record<string, unknown> | undefined;
  if (!json.success || !data?.agents) {
    console.warn('[remote-agents] fetchAllAgents unexpected format:', json);
    return null;
  }
  const rawAgents = data.agents as Record<string, unknown>[];
  const agents = rawAgents.map(normalizeAgent);
  agentsCache = agents;
  lastFetchAt = Date.now();
  return agents;
}

/**
 * Smart refresh: call manifest first, only fetch full data if contentHash changed.
 * Returns the cached/fetched agents, or null on failure.
 * Returns { agents, updated } where updated=true means new data was fetched.
 */
export async function refreshAgentsIfNeeded(): Promise<{
  agents: RemoteAgent[] | null;
  updated: boolean;
}> {
  // If we have a recent cache (< 60s), return it directly
  if (agentsCache && Date.now() - lastFetchAt < 60_000) {
    return { agents: agentsCache, updated: false };
  }

  // Try manifest first for incremental check
  const manifest = await fetchAgentManifest();
  if (manifest) {
    const newHash = computeManifestHash(manifest);
    if (agentsCache && newHash === manifestHash) {
      // No change — return cache
      lastFetchAt = Date.now();
      return { agents: agentsCache, updated: false };
    }
    manifestHash = newHash;
  }

  // Fetch full data
  const agents = await fetchAllAgents();
  return { agents, updated: !!agents };
}

export function resolveSubagentDefs(agent: RemoteAgent): Record<string, { description: string; prompt: string; tools?: string[]; skills?: string[]; maxTurns?: number }> | undefined {
  if (!agent.subagents || agent.subagents.length === 0) return undefined;
  const defs: Record<string, { description: string; prompt: string; tools?: string[]; skills?: string[]; maxTurns?: number }> = {};
  for (const subId of agent.subagents) {
    const sub = getCachedAgent(subId);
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

/** Get cached agent by ID. Returns undefined if not cached. */
export function getCachedAgent(id: string): RemoteAgent | undefined {
  return agentsCache?.find((a) => a.id === id);
}

/** Get all cached agents. Returns empty array if not cached. */
export function getCachedAgents(): RemoteAgent[] {
  return agentsCache ?? [];
}

/** Force clear the cache (e.g., on logout). */
export function clearAgentCache(): void {
  agentsCache = null;
  manifestHash = '';
  lastFetchAt = 0;
}
