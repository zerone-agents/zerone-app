import type Database from 'better-sqlite3';
import type { AgentDefinition } from '@zerone-agent/agent-sdk';
import { getDb } from '@/lib/db';
import {
  canDelegateToSubagents,
  computeAgentBindingDigestFromSnapshot,
  createStoredAgentBindingLoader,
  readAgentSkillsSnapshot,
  readMountedSubagentBindings,
  type AgentBindingSnapshot,
} from './continuation-config';

export interface PersistedAgentRuntimeConfig {
  defaultSkills?: unknown;
  description: string;
  systemPrompt: string;
  allowedTools: string[];
  permissionMode: string;
  maxTurns: number;
  subagentDefs?: Record<string, AgentDefinition>;
}

function readLegacySkillResets(db: Database.Database, agentId: string): string[] {
  try {
    return db.prepare('SELECT setting_key FROM legacy_skill_resets WHERE agent_id=? ORDER BY setting_key')
      .pluck().all(agentId) as string[];
  } catch {
    return [];
  }
}

function readPendingSkillDisables(db: Database.Database, agentId: string): Array<{ targetId: string; name: string }> {
  try {
    return db.prepare(`SELECT target_id AS targetId, skill_name AS name
      FROM pending_skill_disables WHERE agent_id=? ORDER BY target_id, skill_name`).all(agentId) as
      Array<{ targetId: string; name: string }>;
  } catch {
    return [];
  }
}

function buildRuntimeSubagentDefs(
  subagentIds: unknown,
  load: ReturnType<typeof createStoredAgentBindingLoader>,
): Record<string, AgentDefinition> | undefined {
  if (!Array.isArray(subagentIds)) return undefined;
  const defs: Record<string, AgentDefinition> = {};
  for (const requestedId of subagentIds) {
    if (typeof requestedId !== 'string' || !requestedId) continue;
    const sub = load(requestedId);
    if (!sub) continue;
    const cfg = sub.config;
    const desc = cfg.description as Record<string, string> | string | undefined;
    const description = typeof desc === 'string'
      ? desc
      : (desc?.en || desc?.zh || sub.id);
    defs[sub.id] = {
      description,
      prompt: String(cfg.systemPrompt ?? ''),
      ...(Array.isArray(cfg.allowedTools) && (cfg.allowedTools as string[]).length > 0
        ? { capabilities: { allowedTools: cfg.allowedTools as string[] } }
        : {}),
      ...(cfg.maxTurns ? { maxTurns: Number(cfg.maxTurns) } : {}),
    };
  }
  return Object.keys(defs).length > 0 ? defs : undefined;
}

/**
 * Read the effective expert runtime object and its binding digest from ONE
 * consistent SQLite snapshot. Registration and outbound revalidation compare
 * later reads against this exact digest, so runtime config can never silently
 * diverge from the digest frozen on the generation.
 */
export function resolveAgentRuntimeSnapshot(
  db: Database.Database,
  agentId: string | null | undefined,
): { runtimeConfig?: PersistedAgentRuntimeConfig; bindingSnapshot: AgentBindingSnapshot | null } {
  const id = agentId || '';
  if (!id) return { bindingSnapshot: null };
  const read = () => {
    const load = createStoredAgentBindingLoader(db);
    const stored = load(id);
    if (!stored) return { bindingSnapshot: null };
    const cfg = stored.config;
    const desc = cfg.description as Record<string, string> | string | undefined;
    const description = typeof desc === 'string'
      ? desc
      : (desc?.en || desc?.zh || String(cfg.title || id));
    const allowedTools = Array.isArray(cfg.allowedTools) ? cfg.allowedTools as string[] : [];
    const runtimeConfig: PersistedAgentRuntimeConfig = {
      defaultSkills: cfg.defaultSkills,
      description,
      systemPrompt: String(cfg.systemPrompt ?? ''),
      allowedTools,
      permissionMode: String(cfg.permissionMode ?? 'auto'),
      maxTurns: Number(cfg.maxTurns ?? 50),
      ...(Array.isArray(stored.subagents) && stored.subagents.length > 0
        ? { subagentDefs: buildRuntimeSubagentDefs(stored.subagents, load) }
        : {}),
    };
    const mountedSubagents = canDelegateToSubagents(allowedTools, true)
      ? readMountedSubagentBindings(db, stored.subagents, new Set(), load)
      : [];
    const digest = computeAgentBindingDigestFromSnapshot({
      id,
      config: stored.rawConfig,
      skills: readAgentSkillsSnapshot(db, id),
      subagents: mountedSubagents,
      legacySkillResets: readLegacySkillResets(db, id),
      pendingSkillDisables: readPendingSkillDisables(db, id),
    });
    return {
      runtimeConfig,
      bindingSnapshot: { agentId: id, digest },
    };
  };
  return db.inTransaction ? read() : db.transaction(read)();
}

export function resolveAgentConfig(agentId: string | undefined): PersistedAgentRuntimeConfig | undefined {
  if (!agentId) return undefined;
  try {
    return resolveAgentRuntimeSnapshot(getDb(), agentId).runtimeConfig;
  } catch {
    console.warn(`[agent-client] Error loading agent "${agentId}" config from DB`);
    return undefined;
  }
}
