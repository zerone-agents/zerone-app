'use client';

import type { RemoteAgent, AgentConfig, AgentManifestEntry } from '@/types';
import { ipcFetch } from '@/lib/ipc-fetch';
import { setAgentCache } from '@/lib/agent-config-cache';
import { type ConfirmLegacyUpdate, type SkillStatus, loadSkillStatuses, fetchSkillMeta, initializeAgentSkills, installCloudSkill, persistAgentSetup } from '@/lib/agent-activation';

let agentsCache: RemoteAgent[] | null = null;
let manifestHash = '';
let lastFetchAt = 0;
let updaterTimer: ReturnType<typeof setInterval> | null = null;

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

async function initializeActivatedAgentSkills(agents: RemoteAgent[]): Promise<void> {
  await Promise.all(agents.map((agent) => initializeAgentSkills(agent.id)));
}

async function pendingSkillUpdate(name: string, state?: SkillStatus) {
  if (!state) throw new Error('Missing installation status');
  if (state.uninstalled) return null;
  // A version manifest need not publish the marketplace hash. Compare
  // versions in that case and switch via the same versioned endpoint.
  if (state.version && !state.hash) {
    const res = await fetch('/api/skills/' + encodeURIComponent(name) + '/versions');
    if (!res.ok) throw new Error('Cannot check skill versions');
    const { latestVersion, currentVersion } = await res.json();
    if (!latestVersion || currentVersion !== state.version) throw new Error('Unknown skill version');
    if (state.installed && currentVersion === latestVersion) return null;
    return { meta: { name, url: '' }, version: latestVersion as string };
  }
  const meta = await fetchSkillMeta(name);
  if (!meta?.fileHash || meta.name !== name) throw new Error('Cannot check cloud skill');
  return !state.installed || state.hash !== meta.fileHash ? { meta, version: undefined } : null;
}

function defaultNames(agents: RemoteAgent[]) {
  return [...new Set(agents.flatMap(agent => agent.config.defaultSkills ?? []))];
}

export interface SkillUpdateFailure {
  name: string;
  status: number;
  cancelled?: boolean;
}

async function checkSkillUpdates(agents: RemoteAgent[], confirm?: ConfirmLegacyUpdate) {
  const failures: SkillUpdateFailure[] = [];
  const allSkills = defaultNames(agents);
  const inventory = await loadSkillStatuses(allSkills).catch(() => new Map<string, SkillStatus>());
  for (const skillName of allSkills) {
    try {
      const pending = await pendingSkillUpdate(skillName, inventory.get(skillName));
      if (!pending) continue;
      const result = await installCloudSkill(pending.meta, confirm ? { confirm, updateOnly: true } : 'automatic', pending.version);
      if (!result.ok) failures.push({ name: skillName, status: result.status, cancelled: result.cancelled });
    } catch {
      failures.push({ name: skillName, status: 0 });
    }
  }
  return failures;
}

export async function checkAgentsNeedingUpdates(agents: RemoteAgent[]): Promise<Record<string, boolean>> {
  const names = defaultNames(agents);
  const inventory = await loadSkillStatuses(names).catch(() => new Map<string, SkillStatus>());
  const pending = new Set<string>();
  for (const name of names) {
    try {
      if (await pendingSkillUpdate(name, inventory.get(name))) pending.add(name);
    } catch {
      // Other defaults can still be checked when one endpoint is unavailable.
    }
  }
  return Object.fromEntries(agents.map(agent => [
    agent.id, (agent.config.defaultSkills ?? []).some(name => pending.has(name)),
  ]));
}

export async function checkAgentNeedsUpdate(agent: RemoteAgent): Promise<boolean> {
  return (await checkAgentsNeedingUpdates([agent]))[agent.id];
}

export async function updateAgentSkills(agent: RemoteAgent, confirm: ConfirmLegacyUpdate) {
  return checkSkillUpdates([agent], confirm);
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
    await persistAgentSetup(activatedAgents);
    await initializeActivatedAgentSkills(activatedAgents);
  }
  return { agents, updated: !!agents };
}

async function updateActivatedAgents(): Promise<void> {
  const agents = await fetchAllAgents();
  if (!agents) return;

  const activatedIds = await loadActivationStates();
  const activatedAgents = agents.filter(a => activatedIds.has(a.id));

  setAgentCache(activatedAgents);
  await persistAgentSetup(activatedAgents);
  await initializeActivatedAgentSkills(activatedAgents);

  if (activatedAgents.length > 0) {
    const failures = await checkSkillUpdates(activatedAgents);
    for (const { name, status } of failures) console.warn('[agent-updater] Skill update failed', name, status);
  }

  console.log(`[agent-updater] Updated ${activatedAgents.length} activated agents`);
}

export function startAgentUpdater(): void {
  if (updaterTimer) return;

  updaterTimer = setInterval(updateActivatedAgents, 60 * 60 * 1000);

  console.log('[agent-updater] Started (interval: 1 hour)');
}

export function stopAgentUpdater(): void {
  if (updaterTimer) {
    clearInterval(updaterTimer);
    updaterTimer = null;
    console.log('[agent-updater] Stopped');
  }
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
