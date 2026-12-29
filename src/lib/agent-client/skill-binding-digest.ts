import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SkillDefinition } from '@zerone-agent/agent-sdk';
import { getAllActiveManagedSkills, managedTargetId } from '@/lib/db';
import { hashSkillTree, resolveManagedRootPath } from '../managed-skill-storage';
import type { PreparedSkillQuery } from '../skill-resolver';
import type { PersistedAgentRuntimeConfig } from '../agent-runtime-snapshot';
import { canDelegateToSubagents } from '../continuation-config';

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

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).filter(key => record[key] !== undefined).sort()
    .map(key => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(',')}}`;
}

/**
 * Digest the exact effective skill definitions (main + referenced subagents)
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
  return createHash('sha256').update(canonicalize(payload)).digest('hex');
}

/** Resolve skill digest from an exact (possibly frozen prepare) snapshot. */
export function computePreparedSkillDigest(
  prepared: Pick<PreparedSkillQuery, 'main' | 'resolveAgent'>,
  mainAgentId: string | undefined,
  subagentIds: readonly string[],
): string {
  return computeResolvedSkillsDigest({
    mainSkills: prepared.main.skills,
    skillsForSubagent: id => (id === mainAgentId ? prepared.main.skills : prepared.resolveAgent(id).skills),
    subagentIds,
  });
}
