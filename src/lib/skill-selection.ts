import path from 'node:path';
import { SkillRegistry, type SkillDefinition } from '@zerone-agent/agent-sdk';
import type { CloudSkillRecord } from '@/lib/db';
import { isCloudDirectory } from './skill-installation';
import { getZeroneSkillsDir } from './skill-scanner';

export const DISABLED_SKILL_SENTINEL = '__zerone_no_enabled_skills__';

export function toAvailableSkills(enabledSkillNames: string[]): string[] {
  return enabledSkillNames.length > 0 ? enabledSkillNames : [DISABLED_SKILL_SENTINEL];
}

// Cloud installs are keyed by their top-level directory, even when the
// package contains a nested SKILL.md with a different frontmatter name.
export function cloudPackageName(
  skill: { name: string; location?: string },
  cloudNames?: ReadonlySet<string>,
): string | undefined {
  if (!skill.location) return undefined;
  const relative = path.relative(getZeroneSkillsDir(), skill.location);
  const [folder, file] = relative.split(path.sep);
  if (!file || folder === '..' || path.isAbsolute(relative)) return undefined;
  return !cloudNames || cloudNames.has(folder) ? folder : undefined;
}

// The SDK keeps only the last registration per name. Settings and migration
// also need the independent installations shadowed by that registration.
export class UserSkillRegistry extends SkillRegistry {
  readonly projects: SkillDefinition[] = [];
  readonly declarations: SkillDefinition[] = [];

  override register(...args: Parameters<SkillRegistry['register']>): void {
    const [skill, source] = args;
    if (source === 'project') this.projects.push({ ...skill, source });
    if (source === 'user') this.declarations.push({ ...skill, source });
    super.register(...args);
  }

  // Read-only inventory shared by uninstall previews and settings migration.
  // Track ownership before SDK overrides and before assigning any new keys.
  inspectInstallations(
    cloud: CloudSkillRecord[],
    managedRoots: readonly { root: string; pkg: string }[] = [],
    isIgnoredDeclaration?: (skill: SkillDefinition) => boolean,
  ) {
    const cloudNames = new Set(cloud.filter(isCloudDirectory).map(record => record.skillName));
    const managedPackage = (location: string | undefined) => location
      ? managedRoots.find(entry => location === entry.root || location.startsWith(entry.root + path.sep))?.pkg
      : undefined;
    const declarations = this.declarations
      .filter(skill => !isIgnoredDeclaration?.(skill))
      .map(skill => ({
        skill,
        pkg: managedPackage(skill.location) ?? cloudPackageName(skill, cloudNames),
      }));
    const localNames = new Set<string>();
    const owners = new Map<string, string | null>();
    for (const { skill, pkg } of declarations) {
      if (!pkg) localNames.add(skill.name);
      // null marks a local declaration or competing packages. Neither can
      // be treated as a legacy alias for a single cloud installation.
      const previous = owners.get(skill.name);
      if (previous === undefined) owners.set(skill.name, pkg ?? null);
      else if (previous !== pkg) owners.set(skill.name, null);
    }
    const bareKeys = new Set(cloud.filter(s => s.settingKey === s.skillName).map(s => s.skillName));
    const aliases = new Map<string, string[]>();
    for (const [name, pkg] of owners) {
      if (!pkg || bareKeys.has(name)) continue;
      const names = aliases.get(pkg) ?? [];
      names.push(name);
      aliases.set(pkg, names);
    }
    return { declarations, localNames, aliases };
  }
}

export function matchesSkillTool(tool: string) {
  return tool === 'Skill' || (typeof tool === 'string' && tool.endsWith('*') && 'Skill'.startsWith(tool.slice(0, -1)));
}

export type SkillCandidate = {
  skill: SkillDefinition;
  pkg?: string;
  source: 'cloud' | 'zerone' | 'global' | 'project';
  key: string;
  rank: number;
};

// Resolve names before applying preferences. A disabled winner still owns its
// command. Ambiguous aliases cannot displace a declaration or another alias.
export function selectCommands(candidates: SkillCandidate[], reserved = new Set<string>()) {
  const winners = new Map<string, SkillCandidate>();
  const conflicts = new Set<string>();
  const aliases = new Map<string, SkillCandidate | null>();
  for (const item of candidates) {
    const { name } = item.skill;
    const prior = winners.get(name);
    if (!prior || item.rank > prior.rank) {
      winners.set(name, item);
      conflicts.delete(name);
    } else if (item.rank === prior.rank && item.skill.location !== prior.skill.location) {
      conflicts.add(name);
    }
    for (const alias of new Set(item.skill.aliases)) {
      aliases.set(alias, aliases.has(alias) ? null : item);
    }
  }
  const definitions = new Map<SkillCandidate, SkillDefinition>();
  for (const [name, item] of winners) {
    if (conflicts.has(name) || (item.rank < 3 && reserved.has(name))) continue;
    const skill = item.skill;
    definitions.set(item, skill.aliases ? {
      ...skill, aliases: skill.aliases.filter(alias => !winners.has(alias) && aliases.get(alias) === item && (item.rank >= 3 || !reserved.has(alias))),
    } : skill);
  }
  return { definitions, conflicts };
}
