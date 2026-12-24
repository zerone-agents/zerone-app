import { readFile } from 'fs/promises';
import path from 'path';
import { loadSkillsFromFilesystem, type SkillDefinition, SkillRegistry } from '@zerone-agent/agent-sdk';
import { getAgentSkills, getAllCloudSkills, registerLegacyVersion, reconcileLegacyDisables, separateCloudSkillSetting, type CloudSkillRecord } from '@/lib/db';
import { isCloudDirectory, readSkillVersion, locateSkillInstallation, skillTargetId } from './skill-installation';
import { getZeroneSkillsDir } from '@/lib/skill-scanner';

export interface ResolvedSkill {
  targetId?: string;
  settingKey: string;
  isCloud: boolean;
  name: string;
  description: string;
  source: 'cloud' | 'zerone' | 'global';
  enabled: boolean;
  hasDbRecord: boolean;
  content?: string;
  filePath?: string;
}

export interface ResolveSkillsOptions {
  agentId?: string;
  enabledOnly?: boolean;
  includeContent?: boolean;
  view?: 'settings' | 'invocation';
  /** Additional user-level directories. Primarily useful for isolated callers and tests. */
  extraUserSkillDirs?: string[];
}

export const DISABLED_SKILL_SENTINEL = '__zerone_no_enabled_skills__';

export function toAvailableSkills(enabledSkillNames: string[]): string[] {
  return enabledSkillNames.length > 0 ? enabledSkillNames : [DISABLED_SKILL_SENTINEL];
}

// Cloud installs are keyed by their top-level directory, even when the
// package contains a nested SKILL.md with a different frontmatter name.
function cloudPackageName(
  skill: { name: string; location?: string },
  cloudNames: ReadonlySet<string>,
): string | undefined {
  if (!skill.location) return undefined;
  const relative = path.relative(getZeroneSkillsDir(), skill.location);
  const [folder, file] = relative.split(path.sep);
  if (!file || folder === '..' || path.isAbsolute(relative)) return undefined;
  return cloudNames.has(folder) ? folder : undefined;
}

// The SDK keeps only the last registration per name. Settings and migration
// also need the independent installations shadowed by that registration.
export class UserSkillRegistry extends SkillRegistry {
  readonly declarations: SkillDefinition[] = [];

  override register(...args: Parameters<SkillRegistry['register']>): void {
    const [skill, source] = args;
    if (source === 'user') this.declarations.push(skill);
    super.register(...args);
  }

  // Read-only inventory shared by uninstall previews and settings migration.
  // Track ownership before SDK overrides and before assigning any new keys.
  inspectInstallations(cloud: CloudSkillRecord[]) {
    const cloudNames = new Set(cloud.filter(isCloudDirectory).map(record => record.skillName));
    const declarations = this.declarations.map(skill => ({ skill, pkg: cloudPackageName(skill, cloudNames) }));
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

  resolveInstallations(cloud: CloudSkillRecord[], includePlaceholders = false) {
    const seen = new Set(cloud.map(record => record.skillName));
    let migrated = false;
    for (const skill of this.declarations) {
      const installation = locateSkillInstallation(skill.location, true);
      if (installation?.source !== 'cloud') continue;
      const name = path.basename(installation.dir);
      if (seen.has(name)) continue;
      seen.add(name);
      if (!readSkillVersion(name)) continue;
      const id = skillTargetId(installation);
      if (!id) continue;
      registerLegacyVersion(name, id);
      migrated = true;
    }
    if (migrated) cloud = getAllCloudSkills();
    const { declarations, localNames, aliases } = this.inspectInstallations(cloud);
    // An editable cloud placeholder needs its own key even before the files
    // return. Later scans can still reconcile newly discovered aliases.
    const present = new Set(declarations.map(d => d.pkg));
    const packages = new Map<string, string>();
    for (const { skillName, settingKey } of cloud) {
      const key = settingKey === skillName && (includePlaceholders || present.has(skillName) || localNames.has(skillName))
        ? separateCloudSkillSetting(skillName, aliases.get(skillName) ?? [], localNames.has(skillName))
        : settingKey;
      // Never expose stale metadata as a second switch beside a local copy.
      if (present.has(skillName) || !localNames.has(skillName)) packages.set(skillName, key);
    }
    const legacy = cloud.filter(record => record.legacyPackage || record.settingKey === record.skillName);
    if (legacy.length) {
      const owners = new Map<string, string>();
      for (const record of legacy) {
        for (const alias of aliases.get(record.skillName) ?? []) {
          owners.set(alias, packages.get(record.skillName)!);
        }
      }
      reconcileLegacyDisables(owners, localNames);
    }
    const installations = new Map<string, string>();
    for (const { skill, pkg } of declarations) {
      installations.set(skill.name, pkg ? packages.get(pkg)! : skill.name);
    }
    const experts = new Map(cloud.filter(record => record.type === 'expert' && present.has(record.skillName))
      .map(record => [packages.get(record.skillName)!, record.skillName]));
    return { installations, packages, experts, declarations };
  }
}

export async function resolveSkills(options: ResolveSkillsOptions = {}): Promise<ResolvedSkill[]> {
  const {
    agentId,
    enabledOnly = false,
    includeContent = false,
    view = 'settings',
    extraUserSkillDirs = [getZeroneSkillsDir()],
  } = options;

  const registry = new UserSkillRegistry();
  await loadSkillsFromFilesystem(
    process.cwd(),
    ['user'],
    { extraUserSkillDirs },
    registry,
  );
  const cloudRecords = getAllCloudSkills();
  const includePlaceholders = view === 'settings' && !includeContent;
  const { packages, declarations } = registry.resolveInstallations(cloudRecords, includePlaceholders);
  const skillMap = new Map<string, {
    name: string;
    settingKey: string;
    isCloud: boolean;
    description: string;
    source: ResolvedSkill['source'];
    filePath?: string;
    targetId?: string;
  }>();
  const normalizedExtraDirs = extraUserSkillDirs.map((dir) => path.resolve(dir));

  for (const { skill, pkg } of declarations) {
    const filePath = skill.location;
    const resolvedFilePath = filePath ? path.resolve(filePath) : undefined;
    const isExtraUserSkill = resolvedFilePath
      ? normalizedExtraDirs.some((dir) => resolvedFilePath === dir || resolvedFilePath.startsWith(`${dir}${path.sep}`))
      : false;
    const settingKey = pkg ? packages.get(pkg)! : skill.name;
    const name = view === 'invocation' ? skill.name : pkg ?? skill.name;
    const installation = includeContent && view === 'settings' && locateSkillInstallation(filePath, !!pkg);
    const targetId = installation ? skillTargetId(installation) : undefined;
    const rowKey = targetId ? JSON.stringify([targetId, settingKey]) : settingKey;
    skillMap.set(view === 'invocation' ? skill.name : rowKey, {
      name, targetId,
      settingKey,
      isCloud: !!pkg,
      description: skill.description,
      source: isExtraUserSkill ? 'zerone' : 'global',
      filePath,
    });
  }

  if (includePlaceholders) {
    for (const [skillName, settingKey] of packages) {
      if (!skillMap.has(settingKey)) {
        skillMap.set(settingKey, {
          name: skillName, settingKey, isCloud: true, description: '', source: 'cloud',
        });
      }
    }
  }

  const dbSkillMap = agentId
    ? new Map(getAgentSkills(agentId).map(s => [s.skillName, s.enabled]))
    : new Map<string, boolean>();

  let results: ResolvedSkill[] = await Promise.all(Array.from(skillMap.values()).map(async (skill) => {
    const dbEnabled = dbSkillMap.get(skill.settingKey);
    const enabled = dbEnabled ?? false;
    const hasDbRecord = dbEnabled !== undefined;
    const base: ResolvedSkill = {
      name: skill.name, settingKey: skill.settingKey, isCloud: skill.isCloud,
      description: skill.description, source: skill.source, enabled, hasDbRecord,
    };
    if (includeContent && skill.filePath) {
      base.content = await readFile(skill.filePath, 'utf-8');
      base.filePath = skill.filePath;
      if (skill.targetId) base.targetId = skill.targetId;
    }
    return base;
  }));

  if (enabledOnly) {
    results = results.filter((s) => s.enabled);
  }

  results.sort((a, b) => a.name.localeCompare(b.name));

  return results;
}
