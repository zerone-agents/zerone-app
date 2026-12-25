import { lstatSync, realpathSync } from 'node:fs';
import { readFile } from 'fs/promises';
import path from 'path';
import { defaultRegistry, loadSkillsFromFilesystem, type SkillDefinition, SkillRegistry } from '@zerone-agent/agent-sdk';
import {
  cloudSkillSettingKey, getAgentConfig, getAllCloudSkills, readLegacyInstallationDeclarations,
  readLegacySkillResets, readPendingSkillDisables, readSkillPreferences, recordLegacyInstallationDeclarations,
  type CloudSkillRecord,
} from '@/lib/db';
import { cloudDirectoryState, isCloudDirectory, readSkillVersion, locateSkillInstallation, skillTargetId } from './skill-installation';
import { resolveWorkingDirectory } from './working-directory';
import { getGlobalSkillsDir, getZeroneSkillsDir } from '@/lib/skill-scanner';

export interface ResolvedSkill {
  targetId?: string;
  skillSourceId?: string;
  settingKey: string;
  isCloud: boolean;
  name: string;
  description: string;
  source: 'cloud' | 'zerone' | 'global' | 'project';
  preference?: boolean;
  effective: boolean;
  reason?: 'shadowed' | 'conflict' | 'missing' | 'unconfirmed' | 'restricted';
  enabled: boolean;
  hasDbRecord: boolean;
  content?: string;
  filePath?: string;
}

export interface ResolveSkillsOptions {
  agentId?: string;
  cwd?: string;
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
class UserSkillRegistry extends SkillRegistry {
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

}

export function matchesSkillTool(tool: string) {
  return tool === 'Skill' || (typeof tool === 'string' && tool.endsWith('*') && 'Skill'.startsWith(tool.slice(0, -1)));
}

type Candidate = {
  skill: SkillDefinition;
  pkg?: string;
  source: ResolvedSkill['source'];
  key: string;
  rank: number;
};

// Resolve names before applying preferences. A disabled winner still owns its
// command. Ambiguous aliases cannot displace a declaration or another alias.
export function selectCommands(candidates: Candidate[], reserved = new Set<string>()) {
  const winners = new Map<string, Candidate>();
  const conflicts = new Set<string>();
  const aliases = new Map<string, Candidate | null>();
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
  const definitions = new Map<Candidate, SkillDefinition>();
  for (const [name, item] of winners) {
    if (conflicts.has(name) || (item.rank < 3 && reserved.has(name))) continue;
    const skill = item.skill;
    definitions.set(item, skill.aliases ? {
      ...skill, aliases: skill.aliases.filter(alias => !winners.has(alias) && aliases.get(alias) === item && (item.rank >= 3 || !reserved.has(alias))),
    } : skill);
  }
  return { definitions, conflicts };
}

// One operation owns one inventory. No process-wide cache and no default
// rows, package registrations or legacy migrations during discovery.
export async function discoverSkills({ cwd, extraUserSkillDirs = [getZeroneSkillsDir()] }: ResolveSkillsOptions = {}) {
  const registry = new UserSkillRegistry();
  // A session may open in HOME itself, or through a link to it. Never
  // rediscover a disabled user skill as an unrestricted project skill.
  const roots = new Set<string>();
  function firstVisit(dir: string) {
    let key: string;
    try { key = realpathSync(dir); } catch { key = path.resolve(dir); }
    if (roots.has(key)) return false;
    roots.add(key);
    return true;
  }
  firstVisit(getGlobalSkillsDir());
  const dirs = extraUserSkillDirs.filter(firstVisit);
  const project = cwd && firstVisit(path.join(cwd, '.agents', 'skills'));
  const { errors: scanErrors } = await loadSkillsFromFilesystem(cwd || process.cwd(), project ? ['user', 'project'] : ['user'],
    { extraUserSkillDirs: dirs }, registry);
  // An optional root that has never been created is an empty source.
  const errors = scanErrors.filter((error: NodeJS.ErrnoException) =>
    error.code !== 'ENOENT' || !error.path || !roots.has(path.resolve(error.path)));
  const records = getAllCloudSkills();
  const cloud = new Map(records.map(row => [row.skillName, row]));
  const { declarations, localNames, aliases } = registry.inspectInstallations(records);
  // Reading ambiguous legacy opt-outs is conservative. Only the smaller
  // aliases set from inspectInstallations can be moved or deleted.
  const legacyNames = new Map<string, Set<string>>();
  for (const record of records) {
    if (record.legacyPackage || record.settingKey === record.skillName) {
      legacyNames.set(record.skillName, new Set());
    }
  }
  for (const { skill, pkg } of declarations) {
    if (pkg && pkg !== skill.name) legacyNames.get(pkg)?.add(skill.name);
  }
  const legacyTargets = new Map<string, string>();
  for (const pkg of legacyNames.keys()) {
    const record = cloud.get(pkg);
    if (!record || !isCloudDirectory(record)) continue;
    const targetId = skillTargetId({ dir: path.join(getZeroneSkillsDir(), pkg), source: 'cloud' });
    if (targetId) legacyTargets.set(pkg, targetId);
  }
  const knownLegacyDeclarations = readLegacyInstallationDeclarations([...legacyTargets.values()]);
  const newDeclarations: Array<[string, string]> = [];
  for (const [pkg, targetId] of legacyTargets) {
    let recorded = knownLegacyDeclarations.get(targetId);
    for (const alias of legacyNames.get(pkg) ?? []) {
      if (!recorded?.has(alias)) {
        newDeclarations.push([targetId, alias]);
        if (!recorded) {
          recorded = new Set();
          knownLegacyDeclarations.set(targetId, recorded);
        }
        recorded.add(alias);
      }
    }
  }
  if (newDeclarations.length) {
    try {
      recordLegacyInstallationDeclarations(newDeclarations);
    } catch {
      // Discovery must stay resilient under transient locks or read-only DBs.
    }
  }
  const pending = new Set<string>();
  const checked = new Set<string>();
  const candidates: Candidate[] = [];
  const packages = new Map<string, string>();
  for (const row of records) {
    packages.set(row.skillName, cloudSkillSettingKey(row));
  }
  for (const { skill, pkg } of declarations) {
    const folder = cloudPackageName(skill);
    if (folder && !cloud.has(folder) && !checked.has(folder)) {
      checked.add(folder);
      if (readSkillVersion(folder)) pending.add(folder);
    }
    const extra = skill.location && extraUserSkillDirs.some(dir => skill.location!.startsWith(path.resolve(dir) + path.sep));
    const key = pkg ? packages.get(pkg)! : folder && pending.has(folder) ? 'pending:' + folder : skill.name;
    candidates.push({ skill, pkg, key,
      source: extra ? 'zerone' : 'global', rank: pkg ? 3 : extra ? 2 : 1 });
  }
  for (const skill of registry.projects) {
    candidates.push({ skill, key: skill.name, source: 'project', rank: 4 });
  }
  // Keep known commands reserved while a published package is unreadable.
  // Only uninstalling it or publishing a different manifest releases them.
  const reserved = new Set<string>();
  for (const record of records) {
    if (!record.commandNames || cloudDirectoryState(record) === 'replaced') continue;
    for (const name of JSON.parse(record.commandNames) as string[]) reserved.add(name);
  }
  const { definitions, conflicts } = selectCommands(candidates, reserved);
  const present = new Set(declarations.map(d => d.pkg));

  function resolve(agentId?: string) {
    const config = agentId ? getAgentConfig(agentId)?.config : undefined;
    const bindings = new Set(Array.isArray(config?.defaultSkills) ? config.defaultSkills : []);
    const tools = config?.allowedTools;
    const restricted = Array.isArray(tools) && tools.length > 0 && !tools.some(matchesSkillTool);
    const resets = agentId && legacyNames.size ? readLegacySkillResets(agentId) : undefined;
    const pendingDisables = agentId && legacyTargets.size ? readPendingSkillDisables(agentId) : undefined;
    const preferences = agentId ? readSkillPreferences(agentId) : new Map<string, never>();
    const skills: SkillDefinition[] = [];
    const rows: ResolvedSkill[] = [];
    function choice(key: string, pkg?: string) {
      const row = cloud.get(pkg ?? '');
      const current = preferences.get(key);
      if (current?.explicit) return !!current.enabled;
      if (current?.enabled === 0) return false;
      if (row && resets?.has(key)) return undefined;
      if (row && (row.legacyPackage || row.settingKey === pkg)) {
        const old = preferences.get(row.skillName);
        if (row.settingKey === pkg && old?.explicit && !localNames.has(row.skillName)) return !!old.enabled;
        if (row.settingKey === pkg && old?.enabled === 0 && !old.explicit) return false;
        const targetId = legacyTargets.get(row.skillName);
        const staged = targetId ? pendingDisables?.get(targetId) : undefined;
        const known = targetId ? knownLegacyDeclarations.get(targetId) : legacyNames.get(row.skillName);
        if ([...known ?? []].some(alias => {
          const prior = preferences.get(alias);
          return (prior?.enabled === 0 && !prior.explicit) || !!staged?.has(alias);
        })) return false;
      }
      return undefined;
    }
    function append(key: string, pkg?: string, candidate?: Candidate) {
      const project = candidate?.source === 'project';
      const preference = project ? undefined : choice(key, pkg);
      const enabled = project || (preference ?? (cloud.get(pkg ?? '')?.type !== 'expert' || bindings.has(pkg)));
      const skill = candidate && definitions.get(candidate);
      const reason = !candidate ? 'missing' : candidate.source === 'zerone' && cloudPackageName(candidate.skill, pending) ? 'unconfirmed'
        : conflicts.has(candidate.skill.name) ? 'conflict' : !skill ? 'shadowed'
        : restricted || skill.userInvocable === false || (skill.isEnabled && !skill.isEnabled()) ? 'restricted' : undefined;
      const effective = enabled && !reason;
      if (effective && skill) skills.push(skill);
      rows.push({
        name: candidate?.skill.name ?? pkg!, settingKey: key, isCloud: !!pkg,
        description: candidate?.skill.description ?? '', source: candidate?.source ?? 'cloud',
        enabled, effective, reason, preference, hasDbRecord: preference !== undefined,
        filePath: candidate?.skill.location,
      });
    }
    for (const item of candidates) append(item.key, item.pkg, item);
    for (const [pkg, key] of packages) {
      if (!present.has(pkg) && !localNames.has(pkg)) append(key, pkg);
    }
    // Keep the SDK's previous built-in policy for tasks without an Agent.
    if (!agentId && !restricted) {
      const reserved = new Set(candidates.flatMap(item => [item.skill.name, ...item.skill.aliases ?? []]));
      for (const skill of defaultRegistry.getUserInvocable()) {
        if (!reserved.has(skill.name)) skills.push({ ...skill, aliases: skill.aliases?.filter(a => !reserved.has(a)) });
      }
    }
    return { skills, rows };
  }
  return { resolve, errors, records, declarations, packages, localNames, aliases, legacyNames };
}

// Sending can select a project definition, but that must never make the
// project directory an uninstall target. Bind both the link and its target.
function sourceId(row: ResolvedSkill) {
  if (!row.filePath) return;
  try {
    const dir = path.dirname(row.filePath);
    const real = realpathSync(row.filePath);
    const identity = (file: string) => {
      const stat = lstatSync(file, { bigint: true });
      return [file, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)];
    };
    const installation = locateSkillInstallation(row.filePath, row.isCloud);
    return JSON.stringify([row.source, row.settingKey, row.filePath,
      installation && skillTargetId(installation), identity(dir), identity(path.dirname(real)), real]);
  } catch {
    return;
  }
}

// Validate before persisting the message. Hand the same resolved definitions
// to the SDK so a queued selection cannot be rebound by a second discovery.
export async function prepareSkillQuery(workingDirectory: string | undefined, agentId: string | undefined,
  name: string, expectedSource: string) {
  const directory = resolveWorkingDirectory([{ path: workingDirectory, source: 'requested' }]);
  const inventory = await discoverSkills({ cwd: directory.path });
  const main = inventory.resolve(agentId);
  const selected = main.rows.find(row => row.name === name && row.effective);
  if (!selected || sourceId(selected) !== expectedSource) return;
  return { directory, inventory, main };
}

export type PreparedSkillQuery = NonNullable<Awaited<ReturnType<typeof prepareSkillQuery>>>;

export async function resolveSkillView(options: ResolveSkillsOptions = {}) {
  const inventory = await discoverSkills(options);
  const { rows } = inventory.resolve(options.agentId);
  const names = new Map([...inventory.packages].map(([name, key]) => [key, name]));
  const result = new Map<string, ResolvedSkill>();
  for (const row of rows) {
    const invocation = options.view === 'invocation';
    if ((invocation || options.enabledOnly) && !row.effective) continue;
    if (!invocation && row.isCloud) {
      row.name = names.get(row.settingKey)!;
    }
    if (invocation) {
      row.skillSourceId = sourceId(row);
      if (!row.skillSourceId) continue;
    }
    if (options.includeContent && row.filePath) {
      const installation = locateSkillInstallation(row.filePath, row.isCloud);
      if (!invocation && installation) row.targetId = skillTargetId(installation);
      try {
        row.content = await readFile(row.filePath, 'utf-8');
      } catch {
        row.reason = 'missing';
        row.effective = false;
        if (invocation) continue;
      }
    } else {
      delete row.filePath;
    }
    const key = invocation ? row.name : JSON.stringify([row.targetId, row.settingKey]);
    const previous = result.get(key);
    if (!previous || (!previous.effective && (row.effective || !row.reason))) result.set(key, row);
  }
  return {
    skills: [...result.values()].sort((a, b) => a.name.localeCompare(b.name)),
    incomplete: inventory.errors.length > 0,
  };
}

export async function resolveSkills(options: ResolveSkillsOptions = {}) {
  return (await resolveSkillView(options)).skills;
}
