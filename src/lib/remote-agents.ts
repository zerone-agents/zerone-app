'use client';

import type { RemoteAgent, AgentConfig, AgentManifestEntry } from '@/types';
import { ipcFetch } from '@/lib/ipc-fetch';
import { setAgentCache } from '@/lib/agent-config-cache';
import { type ConfirmLegacyUpdate, type SkillStatus, loadSkillStatuses, fetchSkillMeta, installCloudSkill, persistAgentSetup } from '@/lib/agent-activation';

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

async function pendingSkillUpdate(name: string, state?: SkillStatus, expertOnly = false) {
  if (!state) throw new Error('Missing installation status');
  if (state.uninstalled) return null;
  if (expertOnly && state.type !== undefined && state.type !== null && state.type !== 'expert') return null;
  // An explicit version pin opts out of automatic/marketplace latest tracking.
  if (state.pinnedVersion) return null;
  // A version manifest need not publish the marketplace hash. Compare
  // versions in that case and switch via the same versioned endpoint.
  if (state.version && !state.hash) {
    if (expertOnly) {
      const meta = await fetchSkillMeta(name);
      if (meta && meta.name === name && meta.type && meta.type !== 'expert') return null;
      if (state.type !== 'expert' && (!meta || meta.name !== name || meta.type !== 'expert')) return null;
    }
    const res = await fetch('/api/skills/' + encodeURIComponent(name) + '/versions');
    if (!res.ok) throw new Error('Cannot check skill versions');
    const { latestVersion, currentVersion } = await res.json();
    if (!latestVersion || currentVersion !== state.version) throw new Error('Unknown skill version');
    if (state.installed && currentVersion === latestVersion) return null;
    return { meta: { name, url: '', type: state.type ?? undefined }, version: latestVersion as string };
  }
  const meta = await fetchSkillMeta(name);
  if (!meta || meta.name !== name) throw new Error('Cannot check cloud skill');
  if (expertOnly && meta.type && meta.type !== 'expert') return null;
  if (expertOnly && state.type !== 'expert' && meta.type !== 'expert') return null;
  if (!meta.fileHash) throw new Error('Cannot check cloud skill');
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

async function checkSkillUpdates(agents: RemoteAgent[], confirm?: ConfirmLegacyUpdate, expertOnly = false) {
  const failures: SkillUpdateFailure[] = [];
  const allSkills = defaultNames(agents);
  let inventory: Map<string, SkillStatus>;
  try {
    inventory = await loadSkillStatuses(allSkills);
  } catch {
    return expertOnly ? [{ name: '', status: 500 }] : allSkills.map(name => ({ name, status: 0 }));
  }
  for (const skillName of allSkills) {
    try {
      const pending = await pendingSkillUpdate(skillName, inventory.get(skillName), expertOnly);
      if (!pending) continue;
      const result = await installCloudSkill(pending.meta, confirm ? { confirm, updateOnly: true } : 'automatic', pending.version);
      if (!result.ok) failures.push({ name: skillName, status: result.status, cancelled: result.cancelled });
    } catch {
      const confirmedExpert = inventory.get(skillName)?.type === 'expert';
      failures.push({ name: expertOnly && !confirmedExpert ? '' : skillName, status: 0 });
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
      if (await pendingSkillUpdate(name, inventory.get(name), true)) pending.add(name);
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
  return checkSkillUpdates([agent], confirm, true);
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
