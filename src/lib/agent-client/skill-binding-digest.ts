import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentDefinition, SkillDefinition } from '@zerone-agent/agent-sdk';
import { getAllActiveManagedSkills, getDb, managedTargetId } from '@/lib/db';
import { hashSkillTree, resolveManagedRootPath } from '../managed-skill-storage';
import type { PreparedSkillQuery } from '../skill-resolver';
import type { PersistedAgentRuntimeConfig } from '../agent-runtime-snapshot';
import { canDelegateToSubagents, canonicalJson } from '../continuation-config';
import { buildSubagentDefinitions } from './subagent-policy';
import { filterBoundSkills, resolveSessionSkills } from './skill-adapter';

/** Mirror buildSubagentDefinitions key set for route-level skill prechecks. */
export function resolveSkillSubagentIds(
  runtimeConfig: PersistedAgentRuntimeConfig | undefined,
  mainAgentId: string | undefined,
): string[] {
  if (!canDelegateToSubagents(runtimeConfig?.allowedTools, runtimeConfig !== undefined)) return [];
  const ids = new Set<string>(Object.keys(runtimeConfig?.subagentDefs ?? {}));
  if (mainAgentId) ids.add(mainAgentId);
  return [...ids].sort();
}

/**
 * Digest the exact mounted skill definitions (main + referenced subagents)
 * resolved in one inventory snapshot. Captures source, active managed version
 * target/commands, aliases and the live skill directory tree content — not just
 * preference rows — so uninstall/version-commit/content changes are visible.
 */
export function computeResolvedSkillsDigest(input: {
  mainSkills: SkillDefinition[];
  skillsForSubagent: (id: string) => SkillDefinition[];
  subagentIds?: readonly string[];
}): string {
  let managedRoots: Array<{ root: string; pkg: string; targetId: string; version: string | null; commands: string[] }> | undefined;
  const getManagedRoots = () => {
    if (managedRoots) return managedRoots;
    try {
      managedRoots = getAllActiveManagedSkills().flatMap(({ record, version }) => {
        const root = resolveManagedRootPath(version.rootPath);
        return root ? [{
          root: path.resolve(root),
          pkg: record.skillName,
          targetId: managedTargetId(record),
          version: version.version,
          commands: [...(version.commands ?? [])].sort(),
        }] : [];
      });
    } catch {
      managedRoots = [];
    }
    return managedRoots;
  };
  const treeHashes = new Map<string, string>();
  const describeSkill = (skill: SkillDefinition) => {
    const dir = skill.skillDir || (skill.location ? path.dirname(skill.location) : undefined);
    const dirKey = dir ? path.resolve(dir) : '';
    if (!treeHashes.has(dirKey)) {
      let treeHash: string | null = null;
      try {
        if (dir && fs.existsSync(dir)) treeHash = hashSkillTree(dir);
      } catch {
        treeHash = null;
      }
      treeHashes.set(dirKey, treeHash ?? 'unreadable');
    }
    const resolvedDir = dirKey ? (() => { try { return path.resolve(dir!); } catch { return dirKey; } })() : '';
    const managed = getManagedRoots()
      .filter(entry => resolvedDir === entry.root || resolvedDir.startsWith(entry.root + path.sep))
      .sort((a, b) => b.root.length - a.root.length)[0];
    let isEnabled: boolean | undefined;
    try { isEnabled = skill.isEnabled ? !!skill.isEnabled() : undefined; } catch { isEnabled = false; }
    return {
      name: skill.name,
      description: skill.description,
      aliases: [...(skill.aliases ?? [])].sort(),
      source: skill.source ?? null,
      userInvocable: skill.userInvocable !== false,
      isEnabled: isEnabled ?? null,
      location: skill.location ?? null,
      treeHash: treeHashes.get(dirKey),
      ...(managed ? {
        package: managed.pkg,
        targetId: managed.targetId,
        version: managed.version,
        commands: managed.commands,
      } : {}),
    };
  };
  const describeList = (list: SkillDefinition[]) => [...list]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(describeSkill);
  const subagents = [...new Set(input.subagentIds ?? [])]
    .sort()
    .map(id => ({ id, skills: describeList(input.skillsForSubagent(id)) }));
  const payload = {
    version: 1,
    main: describeList(input.mainSkills),
    subagents,
  };
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

/**
 * Compute the digest from the exact skills the SDK would actually mount after
 * subagent inheritance/disallowed-tools policy and bindSkills allowlist
 * filtering. Unmounted default skills therefore never cause false blocking.
 */
export function computeEffectiveSkillsDigest(input: {
  runtimeConfig?: PersistedAgentRuntimeConfig;
  mainAgentId?: string;
  mainSkills: SkillDefinition[];
  skillsForSubagent: (id: string) => SkillDefinition[];
}): string {
  const mainDefinition = {
    description: '',
    prompt: '',
    ...(input.runtimeConfig?.allowedTools.length
      ? { capabilities: { allowedTools: input.runtimeConfig.allowedTools } }
      : {}),
  } as AgentDefinition;
  const subagentDefinitions = canDelegateToSubagents(
    input.runtimeConfig?.allowedTools,
    input.runtimeConfig !== undefined,
  )
    ? buildSubagentDefinitions(input.runtimeConfig?.subagentDefs ?? {}, mainDefinition, input.mainAgentId)
    : undefined;
  const subagentIds = Object.keys(subagentDefinitions ?? {});
  const mainSkills = filterBoundSkills(mainDefinition, input.mainSkills);
  const skillsForSubagent = (id: string): SkillDefinition[] => {
    const definition = subagentDefinitions?.[id];
    if (!definition) return [];
    const raw = id === input.mainAgentId ? input.mainSkills : input.skillsForSubagent(id);
    return filterBoundSkills(definition, raw);
  };
  return computeResolvedSkillsDigest({
    mainSkills,
    skillsForSubagent,
    subagentIds,
  });
}

/** Resolve skill digest from an exact (possibly frozen prepare) snapshot. */
export function computePreparedSkillDigest(
  prepared: Pick<PreparedSkillQuery, 'main' | 'resolveAgent'>,
  mainAgentId: string | undefined,
  runtimeConfig?: PersistedAgentRuntimeConfig,
): string {
  return computeEffectiveSkillsDigest({
    runtimeConfig,
    mainAgentId,
    mainSkills: prepared.main.skills,
    skillsForSubagent: id => (id === mainAgentId ? prepared.main.skills : prepared.resolveAgent(id).skills),
  });
}

/** Resolve the current effective mounted skill digest from fresh SQLite/filesystem state. */
export async function computeCurrentSkillsDigest(input: {
  cwd: string;
  mainAgentId?: string;
  runtimeConfig?: PersistedAgentRuntimeConfig;
}): Promise<string> {
  const subagentIds = resolveSkillSubagentIds(input.runtimeConfig, input.mainAgentId);
  const current = await resolveSessionSkills({
    cwd: input.cwd,
    mainAgentId: input.mainAgentId,
    subagentIds,
  });
  return computeEffectiveSkillsDigest({
    runtimeConfig: input.runtimeConfig,
    mainAgentId: input.mainAgentId,
    mainSkills: current.mainSkills,
    skillsForSubagent: id => current.skillsForSubagent(id),
  });
}

/**
 * Cheap DB-only fingerprint used to skip re-discovering/hashing skill trees
 * when no managed version, uninstall, or per-agent skill preference changed.
 */
export function readSkillStateFingerprint(): string | null {
  try {
    const db = getDb();
    const read = (table: string) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
    return createHash('sha256').update(canonicalJson({
      cloudSkills: read('cloud_skills'),
      cloudVersions: read('cloud_skill_versions'),
      uninstalls: read('cloud_skill_uninstalls'),
      agentSkills: read('agent_skills'),
      pendingDisables: read('pending_skill_disables'),
      legacyResets: read('legacy_skill_resets'),
    })).digest('hex');
  } catch {
    return null;
  }
}
