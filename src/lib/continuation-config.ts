import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { getPreset, mergeBuiltinProvider } from './provider-catalog-sync';

/**
 * Stable, non-sensitive configuration digest. Credentials/API keys, headers and
 * provider options are deliberately excluded so rotation never persists any
 * credential material (even in a derived form) and never silently changes the
 * bound endpoint/model/prompt/tool contract. Changing the endpoint, protocol,
 * model catalog or expert prompt/tool restrictions changes the digest.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null';
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).filter(key => record[key] !== undefined).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  try { return JSON.parse(value); } catch { return value; }
}

export interface ProviderBindingInput {
  id: string;
  protocol?: string | null;
  base_url?: string | null;
  preset_key?: string | null;
  is_builtin?: number | boolean | null;
  role_models_json?: string | null;
  api_key?: string | null;
}

export interface MountedSubagentBinding {
  id: string;
  description: string;
  prompt: string;
  allowedTools: string[];
  permissionMode: string;
  maxTurns: number | null;
}

export interface AgentBindingInput {
  id: string;
  config: unknown;
  skills?: Array<{ skillName: string; enabled: number }>;
  subagents?: MountedSubagentBinding[];
}

export interface ProviderBindingSnapshot {
  providerId: string;
  digest: string;
}

export interface AgentBindingSnapshot {
  agentId: string;
  digest: string;
}

function readProviderModels(db: Database.Database, providerId: string) {
  try {
    const rows = db.prepare(`SELECT model_id, enabled, capabilities_json, variants_json
      FROM provider_models WHERE provider_id=? ORDER BY model_id`).all(providerId) as Array<{
        model_id: string; enabled: number; capabilities_json?: string; variants_json?: string;
      }>;
    return rows.map(row => ({
      modelId: row.model_id,
      enabled: Number(row.enabled ?? 1),
      capabilities: parseJson(row.capabilities_json),
      variants: parseJson(row.variants_json),
    }));
  } catch {
    return [];
  }
}

function readPresetBindingShape(presetKey: string | null | undefined) {
  if (!presetKey) return null;
  const preset = getPreset(presetKey);
  if (!preset) return { key: presetKey, present: false };
  // Include catalog identity/presence and non-secret endpoint/protocol fields,
  // never credential content or credential hashes. Catalog becoming empty or
  // preset removal (fallback to raw row) therefore changes the digest.
  return {
    key: preset.key,
    present: true,
    protocol: preset.protocol,
    baseUrl: preset.baseUrl,
    models: (preset.defaultModels ?? []).map(model => ({
      modelId: model.modelId,
      selectionId: model.selectionId ?? null,
      contextWindow: model.contextWindow ?? null,
    })),
  };
}

/** Digest from the exact provider object frozen for outbound use. */
export function computeProviderBindingDigestForProvider(db: Database.Database, provider: ProviderBindingInput): string {
  const isBuiltin = Number(provider.is_builtin ?? 0) === 1;
  return digest({
    version: 1,
    providerId: provider.id,
    protocol: provider.protocol ?? '',
    baseUrl: provider.base_url ?? '',
    presetKey: provider.preset_key ?? '',
    isBuiltin: Number(provider.is_builtin ?? 0),
    // Only builtin preset rows inherit template fields at runtime. Custom
    // services created from a preset keep their own stored endpoint/model, so
    // unrelated template default changes must not change their binding digest.
    preset: isBuiltin ? readPresetBindingShape(provider.preset_key) : null,
    roleModels: parseJson(provider.role_models_json),
    models: readProviderModels(db, provider.id),
    // Presence only: key rotation stays allowed without storing/hashing secret material.
    hasApiKey: !!provider.api_key,
  });
}

/** Capture the non-sensitive binding from the resolved outbound provider now. */
export function captureProviderBindingSnapshot(db: Database.Database, provider: ProviderBindingInput | undefined | null): ProviderBindingSnapshot | null {
  if (!provider?.id) return null;
  return { providerId: provider.id, digest: computeProviderBindingDigestForProvider(db, provider) };
}

/**
 * Resolve the effective provider object including builtin preset overrides.
 * Registration, claim and dispatch must digest the same effective config that
 * /chat resolved, not the stale raw api_providers row.
 */
function readEffectiveProviderForBinding(db: Database.Database, providerId: string): ProviderBindingInput | undefined {
  const row = db.prepare(`SELECT * FROM api_providers WHERE id=?`).get(providerId) as
    Parameters<typeof mergeBuiltinProvider>[0] | undefined;
  if (!row) return undefined;
  return mergeBuiltinProvider(row);
}

export function computeProviderBindingDigest(db: Database.Database, providerId: string | null | undefined): string | null {
  const id = providerId || '';
  if (!id) return null;
  const provider = readEffectiveProviderForBinding(db, id);
  if (!provider) return null;
  return computeProviderBindingDigestForProvider(db, provider);
}

export function readAgentSkillsSnapshot(db: Database.Database, agentId: string): Array<{ skillName: string; enabled: number }> {
  try {
    const rows = db.prepare(`SELECT skill_name, enabled FROM agent_skills
      WHERE agent_id=? ORDER BY skill_name`).all(agentId) as Array<{ skill_name: string; enabled: number }>;
    return rows.map(item => ({ skillName: item.skill_name, enabled: Number(item.enabled ?? 1) }));
  } catch {
    return [];
  }
}

export function computeAgentBindingDigestFromSnapshot(input: AgentBindingInput): string {
  return digest({
    version: 1,
    agentId: input.id,
    config: input.config,
    skills: input.skills ?? [],
    // Effective definitions actually mounted by resolveAgentConfig: direct
    // referenced experts are only mounted when the main expert may delegate.
    subagents: input.subagents ?? [],
  });
}

function canMountSubagents(config: Record<string, unknown>): boolean {
  const allowed = Array.isArray(config.allowedTools) ? config.allowedTools as string[] : [];
  return allowed.some(tool => tool === '*' || ['Task', 'MultiTask'].some(
    name => tool === name || (tool.endsWith('*') && name.startsWith(tool.slice(0, -1))),
  ));
}

function readMountedSubagentBindings(
  db: Database.Database,
  subagentIds: unknown,
  visited: Set<string> = new Set(),
): MountedSubagentBinding[] {
  if (!Array.isArray(subagentIds)) return [];
  const result: MountedSubagentBinding[] = [];
  for (const rawId of subagentIds) {
    if (typeof rawId !== 'string' || !rawId || visited.has(rawId)) continue;
    visited.add(rawId);
    const row = db.prepare('SELECT config_json FROM agent_configs WHERE agent_id=?').get(rawId) as
      { config_json: string } | undefined;
    if (!row) continue;
    let stored: { id?: unknown; config?: unknown; subagents?: unknown };
    try { stored = JSON.parse(row.config_json) as typeof stored; } catch { continue; }
    if (!stored?.config || typeof stored.config !== 'object') continue;
    const cfg = stored.config as Record<string, unknown>;
    const desc = cfg.description as Record<string, unknown> | string | undefined;
    const description = typeof desc === 'string'
      ? desc
      : (desc && typeof desc === 'object'
        ? String((desc as Record<string, unknown>).en || (desc as Record<string, unknown>).zh || stored.id || rawId)
        : String(stored.id || rawId));
    const allowedTools = Array.isArray(cfg.allowedTools)
      ? (cfg.allowedTools as unknown[]).filter((item): item is string => typeof item === 'string')
      : [];
    result.push({
      id: typeof stored.id === 'string' ? stored.id : rawId,
      description,
      prompt: String(cfg.systemPrompt ?? ''),
      allowedTools,
      permissionMode: String(cfg.permissionMode ?? 'auto'),
      maxTurns: cfg.maxTurns !== undefined && cfg.maxTurns !== null && Number.isFinite(Number(cfg.maxTurns))
        ? Number(cfg.maxTurns) : null,
    });
    // Include recursively referenced subexperts in stable order as part of the
    // effective configuration tree. Cycles are ignored deterministically.
    const nested = readMountedSubagentBindings(db, stored.subagents, visited);
    if (nested.length) result.push(...nested);
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

/** Capture expert config + skill rows from the exact resolved snapshot. */
export function captureAgentBindingSnapshot(
  db: Database.Database,
  agentId: string | null | undefined,
  configSnapshot?: unknown,
): AgentBindingSnapshot | null {
  const id = agentId || '';
  if (!id) return null;
  let config = configSnapshot;
  let storedSubagents: unknown;
  const row = db.prepare('SELECT config_json FROM agent_configs WHERE agent_id=?').get(id) as { config_json: string } | undefined;
  if (!row && config === undefined) return null;
  if (row) {
    try {
      const stored = JSON.parse(row.config_json) as { config?: unknown; subagents?: unknown };
      storedSubagents = stored.subagents;
      if (config === undefined) config = stored.config;
    } catch {
      if (config === undefined) return null;
    }
  }
  if (!config || typeof config !== 'object') return null;
  const mountedSubagents = canMountSubagents(config as Record<string, unknown>)
    ? readMountedSubagentBindings(db, storedSubagents)
    : [];
  return {
    agentId: id,
    digest: computeAgentBindingDigestFromSnapshot({
      id,
      config,
      skills: readAgentSkillsSnapshot(db, id),
      subagents: mountedSubagents,
    }),
  };
}

export function computeAgentBindingDigest(db: Database.Database, agentId: string | null | undefined): string | null {
  return captureAgentBindingSnapshot(db, agentId)?.digest ?? null;
}
