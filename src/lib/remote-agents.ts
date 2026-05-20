'use client';

import type { RemoteAgent, AgentConfig, AgentManifestEntry, BackendSkillMeta } from '@/types';
import { ipcFetch } from '@/lib/ipc-fetch';
import { setAgentCache } from '@/lib/agent-config-cache';

let agentsCache: RemoteAgent[] | null = null;
let manifestHash = '';
let lastFetchAt = 0;
let updaterTimer: ReturnType<typeof setInterval> | null = null;

function persistAgentConfigs(agents: RemoteAgent[]): void {
  fetch('/api/agents/persist-configs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agents: agents.map(a => ({ id: a.id, config: a.config, subagents: a.subagents })) }),
  }).catch(() => { });
}

async function loadActivationStates(): Promise<Set<string>> {
  try {
    const res = await fetch('/api/agents/activation-states');
    if (res.ok) {
      const data = (await res.json()) as { states: Record<string, boolean> };
      return new Set(Object.entries(data.states).filter(([, v]) => v).map(([k]) => k));
    }
  } catch { /* ignore */ }
  return new Set();
}

async function checkSkillUpdates(agents: RemoteAgent[]): Promise<void> {
  const allSkills = new Set<string>();
  for (const agent of agents) {
    for (const skill of (agent.config.defaultSkills ?? [])) {
      allSkills.add(skill);
    }
  }

  for (const skillName of allSkills) {
    try {
      const meta = await fetchSkillMeta(skillName);
      if (!meta?.fileHash) continue;

      const hashRes = await fetch(`/api/skills/check-installed?name=${encodeURIComponent(skillName)}`);
      if (!hashRes.ok) continue;
      const { installed } = (await hashRes.json()) as { installed: boolean };

      if (installed) {
        const localHash = await readLocalSkillHash(skillName);
        if (localHash === meta.fileHash) continue;
      }

      const installRes = await fetch('/api/skills/install-cloud', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: meta.name, url: meta.url, fileHash: meta.fileHash }),
      });
      if (installRes.ok) {
        console.log(`[agent-updater] Updated skill: ${skillName}`);
      } else {
        console.warn(`[agent-updater] Failed to update skill: ${skillName}`);
      }
    } catch {
      console.warn(`[agent-updater] Error checking skill: ${skillName}`);
    }
  }
}

export async function checkAgentNeedsUpdate(agent: RemoteAgent): Promise<boolean> {
  const skillNames = agent.config.defaultSkills ?? [];
  if (skillNames.length === 0) return false;

  for (const skillName of skillNames) {
    try {
      const meta = await fetchSkillMeta(skillName);
      if (!meta?.fileHash) continue;

      const hashRes = await fetch(`/api/skills/check-installed?name=${encodeURIComponent(skillName)}`);
      if (!hashRes.ok) continue;
      const { installed } = (await hashRes.json()) as { installed: boolean };

      if (!installed) return true;

      const localHash = await readLocalSkillHash(skillName);
      if (localHash !== meta.fileHash) return true;
    } catch {
      // ignore
    }
  }

  return false;
}

export async function updateAgentSkills(agent: RemoteAgent): Promise<void> {
  await checkSkillUpdates([agent]);
}

async function fetchSkillMeta(name: string): Promise<BackendSkillMeta | null> {
  const json = (await ipcFetch(
    `/api/v1/skills/${encodeURIComponent(name)}`
  )) as Record<string, unknown> | null;
  if (!json) return null;
  const data = json.data as Record<string, unknown> | undefined;
  if (!json.success || !data) return null;
  return data as unknown as BackendSkillMeta;
}

async function readLocalSkillHash(skillName: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/skills/read-hash?name=${encodeURIComponent(skillName)}`);
    if (res.ok) {
      const data = (await res.json()) as { hash: string | null };
      return data.hash;
    }
  } catch { /* ignore */ }
  return null;
}

function computeManifestHash(entries: AgentManifestEntry[]): string {
  return entries
    .map((e) => `${e.id}:${e.contentHash}`)
    .sort()
    .join('|');
}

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

export async function refreshAgentsIfNeeded(): Promise<{
  agents: RemoteAgent[] | null;
  updated: boolean;
}> {
  if (agentsCache && Date.now() - lastFetchAt < 60_000) {
    return { agents: agentsCache, updated: false };
  }

  const manifest = await fetchAgentManifest();
  if (manifest) {
    const newHash = computeManifestHash(manifest);
    if (agentsCache && newHash === manifestHash) {
      lastFetchAt = Date.now();
      return { agents: agentsCache, updated: false };
    }
    manifestHash = newHash;
  }

  const agents = await fetchAllAgents();
  if (agents) {
    const activatedIds = await loadActivationStates();
    const activatedAgents = agents.filter(a => activatedIds.has(a.id));
    setAgentCache(activatedAgents);
    persistAgentConfigs(activatedAgents);
  }
  return { agents, updated: !!agents };
}

async function updateActivatedAgents(): Promise<void> {
  const agents = await fetchAllAgents();
  if (!agents) return;

  const activatedIds = await loadActivationStates();
  const activatedAgents = agents.filter(a => activatedIds.has(a.id));

  setAgentCache(activatedAgents);
  persistAgentConfigs(activatedAgents);

  if (activatedAgents.length > 0) {
    await checkSkillUpdates(activatedAgents);
  }

  console.log(`[agent-updater] Updated ${activatedAgents.length} activated agents`);
}

export function startAgentUpdater(): void {
  if (updaterTimer) return;

  void updateActivatedAgents();

  updaterTimer = setInterval(() => {
    void updateActivatedAgents();
  }, 60 * 60 * 1000);

  console.log('[agent-updater] Started (interval: 1 hour)');
}

export function stopAgentUpdater(): void {
  if (updaterTimer) {
    clearInterval(updaterTimer);
    updaterTimer = null;
    console.log('[agent-updater] Stopped');
  }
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

export function getCachedAgent(id: string): RemoteAgent | undefined {
  return agentsCache?.find((a) => a.id === id);
}

export function getCachedAgents(): RemoteAgent[] {
  return agentsCache ?? [];
}

export function clearAgentCache(): void {
  agentsCache = null;
  manifestHash = '';
  lastFetchAt = 0;
}
