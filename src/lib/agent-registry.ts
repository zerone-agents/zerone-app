/**
 * Agent Registry — remote config fetch, in-memory cache, manifest-based incremental sync.
 *
 * Agent configs are fetched from the remote Golang service and cached in a
 * globalThis singleton (survives Next.js HMR). No local persistence.
 */

import type {
  ApiResponse,
  AgentManifestData,
  AgentListData,
  RemoteAgentConfig,
  CachedAgentEntry,
} from '@/types/agent-registry';

// ── Constants ──

const GLOBAL_KEY = '__agentRegistry__' as const;
const SYNC_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const BACKEND_BASE_URL = 'https://oauth.yioneai.cn';

// ── State ──

interface AgentRegistryState {
  cache: Map<string, CachedAgentEntry>;
  lastManifestCheck: number;
  lastFullFetch: number;
  initialized: boolean;
  initPromise: Promise<void> | null;
  syncTimerId: ReturnType<typeof setInterval> | null;
  listeners: Set<(changedIds: string[]) => void>;
}

function getState(): AgentRegistryState {
  if (!(globalThis as Record<string, unknown>)[GLOBAL_KEY]) {
    (globalThis as Record<string, unknown>)[GLOBAL_KEY] = {
      cache: new Map(),
      lastManifestCheck: 0,
      lastFullFetch: 0,
      initialized: false,
      initPromise: null,
      syncTimerId: null,
      listeners: new Set(),
    } as AgentRegistryState;
  }
  return (globalThis as Record<string, unknown>)[GLOBAL_KEY] as AgentRegistryState;
}

// ── Auth helpers ──

// ── Fetch helpers ──

/**
 * Fetch via Electron main process IPC proxy (bypasses CORS).
 * Falls back to direct fetch for SSR or non-Electron environments.
 */
async function fetchWithAuth<T>(path: string): Promise<T> {
  const url = `${BACKEND_BASE_URL}${path}`;

  // Electron: route through main process to avoid CORS
  if (typeof window !== 'undefined' && window.electronAPI?.registry) {
    const result = await window.electronAPI.registry.fetch(url);
    if (!result.ok) throw new Error(`HTTP ${result.status}`);
    const body = result.body as ApiResponse<T>;
    if (!body.success) throw new Error(body.error || 'API error');
    return body.data;
  }

  // Fallback: direct fetch (SSR or non-Electron)
  const authHeaders: Record<string, string> = {};
  try {
    const token = await window.electronAPI?.auth?.getAccessToken();
    if (token) authHeaders['Authorization'] = `Bearer ${token}`;
  } catch { /* ignore */ }

  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...authHeaders },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as ApiResponse<T>;
  if (!body.success) throw new Error(body.error || 'API error');
  return body.data;
}

// ── Internal fetch functions ──

async function fetchFullAgentList(): Promise<void> {
  const data = await fetchWithAuth<AgentListData>('/api/v1/agents');
  const state = getState();
  state.cache.clear();
  for (const agent of data.agents) {
    state.cache.set(agent.id, { config: agent, cachedAt: Date.now() });
  }
  state.lastFullFetch = Date.now();
}

async function fetchSingleAgent(agentId: string): Promise<RemoteAgentConfig | null> {
  try {
    const agent = await fetchWithAuth<RemoteAgentConfig>(`/api/v1/agents/${encodeURIComponent(agentId)}`);
    const state = getState();
    state.cache.set(agentId, { config: agent, cachedAt: Date.now() });
    return agent;
  } catch (err) {
    console.warn(`[agent-registry] Failed to fetch agent "${agentId}":`, err);
    return null;
  }
}

async function syncWithManifest(): Promise<string[]> {
  const data = await fetchWithAuth<AgentManifestData>('/api/v1/agents/manifest');
  const state = getState();
  const changedIds: string[] = [];

  // Build a set of manifest IDs for detecting removals
  const manifestIds = new Set(data.agents.map((e) => e.id));

  // Check for changed or new agents
  for (const entry of data.agents) {
    const cached = state.cache.get(entry.id);
    if (!cached || cached.config.contentHash !== entry.contentHash) {
      changedIds.push(entry.id);
    }
  }

  // Check for removed agents
  for (const cachedId of state.cache.keys()) {
    if (!manifestIds.has(cachedId)) {
      changedIds.push(cachedId);
    }
  }

  if (changedIds.length === 0) {
    state.lastManifestCheck = Date.now();
    return [];
  }

  // Fetch changed agents individually
  const successfullyUpdated: string[] = [];
  for (const id of changedIds) {
    if (!manifestIds.has(id)) {
      // Agent was removed
      state.cache.delete(id);
      successfullyUpdated.push(id);
    } else {
      const result = await fetchSingleAgent(id);
      if (result) successfullyUpdated.push(id);
    }
  }

  state.lastManifestCheck = Date.now();
  return successfullyUpdated;
}

function notifyListeners(changedIds: string[]): void {
  const state = getState();
  for (const listener of state.listeners) {
    try {
      listener(changedIds);
    } catch {
      // ignore
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('agent-configs-updated', { detail: { changedIds } }),
    );
  }
}

// ── Periodic sync ──

function startPeriodicSync(): void {
  const state = getState();
  if (state.syncTimerId) clearInterval(state.syncTimerId);
  state.syncTimerId = setInterval(async () => {
    try {
      const changed = await syncWithManifest();
      if (changed.length > 0) notifyListeners(changed);
    } catch (err) {
      console.warn('[agent-registry] Periodic sync failed:', err);
    }
  }, SYNC_INTERVAL_MS);
}

// ── Public API ──

/**
 * Initialize the registry. Idempotent — if already initialized, returns immediately.
 * If an init is in flight, returns the existing promise.
 *
 * Gracefully handles backend unavailability: sets initialized=true even on failure
 * so the app can proceed with an empty cache. Periodic sync will retry later.
 */
export async function initializeRegistry(): Promise<void> {
  const state = getState();
  if (state.initialized) return;
  if (state.initPromise) return state.initPromise;

  state.initPromise = (async () => {
    try {
      await fetchFullAgentList();
    } catch (err) {
      console.warn('[agent-registry] Init fetch failed, will retry periodically:', err);
    }
    state.initialized = true;
    startPeriodicSync();
  })();

  try {
    await state.initPromise;
  } finally {
    state.initPromise = null;
  }
}

/**
 * Get a single agent config from cache. Returns null if not found or not initialized.
 * Performs {cwd} and {date} variable replacement on the system prompt.
 */
export function getAgentConfig(
  agentId: string,
  context?: { cwd: string; date: string },
): RemoteAgentConfig | null {
  const state = getState();
  const entry = state.cache.get(agentId);
  if (!entry) return null;

  if (!context) return entry.config;

  // Return a shallow copy with variable-replaced system prompt
  return {
    ...entry.config,
    config: {
      ...entry.config.config,
      systemPrompt: entry.config.config.systemPrompt
        .replace(/\{cwd\}/g, context.cwd)
        .replace(/\{date\}/g, context.date),
    },
  };
}

/**
 * Get all cached agent configs.
 */
export function getAllAgentConfigs(): RemoteAgentConfig[] {
  const state = getState();
  return Array.from(state.cache.values()).map((e) => e.config);
}

/**
 * Get subagent IDs from the default agent's subagents field.
 */
export function getSubagentIds(): string[] {
  const state = getState();
  // Find the default agent and return its subagents
  for (const entry of state.cache.values()) {
    if (entry.config.isDefault) return entry.config.subagents;
  }
  // Fallback: collect all subagent IDs from all agents
  const ids = new Set<string>();
  for (const entry of state.cache.values()) {
    for (const subId of entry.config.subagents) {
      ids.add(subId);
    }
  }
  return Array.from(ids);
}

/**
 * Build the subagent registry for the SDK's `agents` option.
 */
export function buildSubagentRegistry(
  context?: { cwd: string; date: string },
  extraSkillsMap?: Record<string, string[]>,
): Record<string, { description: string; prompt: string; tools?: string[]; skills?: string[]; maxTurns?: number }> {
  const registry: Record<string, { description: string; prompt: string; tools?: string[]; skills?: string[]; maxTurns?: number }> = {};
  const subagentIds = getSubagentIds();

  for (const id of subagentIds) {
    const cfg = getAgentConfig(id, context);
    if (!cfg) continue;
    const extra = extraSkillsMap?.[id] ?? [];
    registry[id] = {
      description: cfg.config.description['zh'] || cfg.config.description['en'] || '',
      prompt: cfg.config.systemPrompt,
      tools: cfg.config.allowedTools.length > 0 ? cfg.config.allowedTools : undefined,
      skills: extra.length > 0 ? extra : undefined,
      maxTurns: cfg.config.maxTurns,
    };
  }
  return registry;
}

/**
 * Check if the registry has been initialized.
 */
export function isInitialized(): boolean {
  return getState().initialized;
}

/**
 * Register a listener for agent config changes. Returns an unsubscribe function.
 */
export function onAgentsChanged(listener: (changedIds: string[]) => void): () => void {
  const state = getState();
  state.listeners.add(listener);
  return () => { state.listeners.delete(listener); };
}

/**
 * Immediately run a manifest sync. Returns IDs of changed agents.
 */
export async function syncNow(): Promise<string[]> {
  const changed = await syncWithManifest();
  if (changed.length > 0) notifyListeners(changed);
  return changed;
}

/**
 * Cleanup: stop sync, clear cache, remove listeners. For testing.
 */
export function destroy(): void {
  const state = getState();
  if (state.syncTimerId) {
    clearInterval(state.syncTimerId);
    state.syncTimerId = null;
  }
  state.cache.clear();
  state.listeners.clear();
  state.initialized = false;
  state.initPromise = null;
  state.lastManifestCheck = 0;
  state.lastFullFetch = 0;
}
