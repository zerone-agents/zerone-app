import { lstatSync, realpathSync } from 'node:fs';
import { readFile } from 'fs/promises';
import path from 'path';
import { defaultRegistry, loadSkillsFromFilesystem, type SkillDefinition } from '@zerone-agent/agent-sdk';
import {
  cloudSkillSettingKey, getAgentConfig, getAllCloudSkills, getAllUninstalledCloudSkills,
  observeLegacyInstallationDeclarations, readLegacyInstallationDeclarations, readLegacySkillResets,
  readPendingSkillDisables, readSkillPreferences,
} from '@/lib/db';
import { discoverZeronePackages } from './skill-discovery';
import { cloudDirectoryState, isCloudDirectory, readSkillVersion, locateSkillInstallation, skillTargetId } from './skill-installation';
import {
  cloudPackageName,
  DISABLED_SKILL_SENTINEL,
  matchesSkillTool,
  selectCommands,
  toAvailableSkills,
  UserSkillRegistry,
  type SkillCandidate,
} from './skill-selection';
import { resolveWorkingDirectory } from './working-directory';
import { getGlobalSkillsDir, getZeroneSkillsDir } from '@/lib/skill-scanner';

export { DISABLED_SKILL_SENTINEL, matchesSkillTool, selectCommands, toAvailableSkills };

export interface ResolvedSkill {
  targetId?: string;
  skillSourceId?: string;
  settingKey: string;
  isCloud: boolean;
  name: string;
  description: string;
  source: 'cloud' | 'zerone' | 'global' | 'project';
  preference?: boolean;
  preferenceSource?: 'explicit' | 'legacy';
  version?: string;
  effective: boolean;
  reason?: 'shadowed' | 'conflict' | 'missing' | 'unconfirmed' | 'restricted';
  enabled: boolean;
  hasDbRecord: boolean;
  content?: string;
  filePath?: string;
}

export type SkillResolvePurpose =
  | 'query'
  | 'settings'
  | 'counts'
  | 'menu'
  | 'uninstall-preview'
  | 'installed-check';

export interface ResolveRequest {
  cwd?: string;
  agentIds?: readonly (string | undefined)[];
  purpose: SkillResolvePurpose;
  includeContent?: boolean;
  extraUserSkillDirs?: string[];
}

export interface InstalledCloudSkillSummary {
  name: string;
  fileHash: string | null;
  installedAt: string;
  updatedAt: string | null;
}

export interface CloudSkillInstallStatus {
  name: string;
  installed: boolean;
  uninstalled: boolean;
  hash: string | null;
  version?: string;
}

export interface InstalledCheckResolution {
  purpose: 'installed-check';
  installedPackages: InstalledCloudSkillSummary[];
  statusOf(names: readonly string[]): CloudSkillInstallStatus[];
}

export interface SkillInventoryResolution {
  purpose: Exclude<SkillResolvePurpose, 'installed-check'>;
  inventory: Awaited<ReturnType<typeof discoverSkills>>;
  incomplete: boolean;
  errors: NodeJS.ErrnoException[];
  byAgent: Map<string | undefined, { skills: SkillDefinition[]; rows: ResolvedSkill[] }>;
  counts: Record<string, string[]>;
  resolveAgent(agentId?: string): { skills: SkillDefinition[]; rows: ResolvedSkill[] };
  viewFor(agentId?: string, options?: { enabledOnly?: boolean; includeContent?: boolean }): Promise<{
    skills: ResolvedSkill[];
    incomplete: boolean;
    restorable: string[];
  }>;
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
    // Observe in memory only during read paths; write transactions flush to SQLite.
    observeLegacyInstallationDeclarations(newDeclarations);
  }
  const versions = new Map<string, string>();
  for (const row of records) {
    const version = row.fileHash ?? readSkillVersion(row.skillName);
    if (version) versions.set(row.skillName, version);
  }
  const pending = new Set<string>();
  const checked = new Set<string>();
  const candidates: SkillCandidate[] = [];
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
    function choice(key: string, pkg?: string): { value: boolean; source: 'explicit' | 'legacy' } | undefined {
      const row = cloud.get(pkg ?? '');
      const current = preferences.get(key);
      if (current?.explicit) return { value: !!current.enabled, source: 'explicit' };
      if (current?.enabled === 0) return { value: false, source: 'legacy' };
      if (row && resets?.has(key)) return undefined;
      if (row && (row.legacyPackage || row.settingKey === pkg)) {
        const old = preferences.get(row.skillName);
        if (row.settingKey === pkg && old?.explicit && !localNames.has(row.skillName)) {
          return { value: !!old.enabled, source: 'explicit' };
        }
        if (row.settingKey === pkg && old?.enabled === 0 && !old.explicit) {
          return { value: false, source: 'legacy' };
        }
        const targetId = legacyTargets.get(row.skillName);
        const staged = targetId ? pendingDisables?.get(targetId) : undefined;
        const known = targetId ? knownLegacyDeclarations.get(targetId) : legacyNames.get(row.skillName);
        if ([...known ?? []].some(alias => {
          const prior = preferences.get(alias);
          return (prior?.enabled === 0 && !prior.explicit) || !!staged?.has(alias);
        })) return { value: false, source: 'legacy' };
      }
      return undefined;
    }
    function append(key: string, pkg?: string, candidate?: SkillCandidate) {
      const project = candidate?.source === 'project';
      const decision = project ? undefined : choice(key, pkg);
      const preference = decision?.value;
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
        enabled, effective, reason, preference,
        ...(decision ? { preferenceSource: decision.source } : {}),
        ...(pkg && versions.has(pkg) ? { version: versions.get(pkg) } : {}),
        hasDbRecord: preference !== undefined,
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

// Unified read-only resolver shared by Query, settings, counts, menus,
// uninstall previews, and batched installation checks.
export function resolve(request: ResolveRequest & { purpose: 'installed-check' }): Promise<InstalledCheckResolution>;
export function resolve(request: ResolveRequest & { purpose: Exclude<SkillResolvePurpose, 'installed-check'> }): Promise<SkillInventoryResolution>;
export function resolve(request: ResolveRequest): Promise<InstalledCheckResolution | SkillInventoryResolution>;
export async function resolve(request: ResolveRequest): Promise<InstalledCheckResolution | SkillInventoryResolution> {
  if (request.purpose === 'installed-check') {
    const packages = await discoverZeronePackages();
    const records = getAllCloudSkills();
    const byName = new Map(records.map(record => [record.skillName, record]));
    const uninstalled = getAllUninstalledCloudSkills();
    const states = new Map(records.map(record => [record.skillName, cloudDirectoryState(record)]));
    const installedPackages: InstalledCloudSkillSummary[] = records
      .filter(record => {
        const state = states.get(record.skillName);
        return packages.has(record.skillName) && (state === 'owned' || state === 'legacy');
      })
      .map(record => ({
        name: record.skillName,
        fileHash: record.fileHash,
        installedAt: record.installedAt,
        updatedAt: record.updatedAt,
      }));
    return {
      purpose: 'installed-check',
      installedPackages,
      statusOf(names: readonly string[]) {
        return names.map(name => {
          const record = byName.get(name);
          const state = record ? states.get(name) : undefined;
          const installed = packages.has(name) && (!record || state === 'owned' || state === 'legacy');
          return {
            name,
            installed,
            uninstalled: uninstalled.has(name),
            hash: installed ? record?.fileHash ?? null : null,
            version: state === 'owned' && !record?.fileHash ? readSkillVersion(name) : undefined,
          };
        });
      },
    };
  }

  // Settings, counts, and uninstall previews are strictly user-level views.
  const effectiveCwd = request.purpose === 'query' || request.purpose === 'menu' ? request.cwd : undefined;
  const inventory = await discoverSkills({
    cwd: effectiveCwd,
    extraUserSkillDirs: request.extraUserSkillDirs,
  });
  const byAgent = new Map<string | undefined, { skills: SkillDefinition[]; rows: ResolvedSkill[] }>();
  function resolveAgent(agentId?: string) {
    const existing = byAgent.get(agentId);
    if (existing) return existing;
    const resolved = inventory.resolve(agentId);
    byAgent.set(agentId, resolved);
    return resolved;
  }
  const counts: Record<string, string[]> = {};
  for (const agentId of new Set(request.agentIds ?? [])) {
    const resolved = resolveAgent(agentId);
    if (agentId !== undefined) {
      counts[agentId] = [...new Set(resolved.rows.filter(row => row.effective).map(row => row.settingKey))];
    }
  }
  const names = new Map([...inventory.packages].map(([name, key]) => [key, name]));
  let uninstalledCache: Set<string> | undefined;
  async function viewFor(
    agentId?: string,
    options: { enabledOnly?: boolean; includeContent?: boolean } = {},
  ) {
    const invocation = request.purpose === 'menu';
    const includeContent = options.includeContent ?? request.includeContent;
    const { rows } = resolveAgent(agentId);
    const result = new Map<string, ResolvedSkill>();
    for (const raw of rows) {
      const row: ResolvedSkill = { ...raw };
      if ((invocation || options.enabledOnly) && !row.effective) continue;
      if (!invocation && row.isCloud) {
        row.name = names.get(row.settingKey)!;
      }
      if (invocation) {
        row.skillSourceId = sourceId(row);
        if (!row.skillSourceId) continue;
      }
      if (includeContent && row.filePath) {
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
    let restorable: string[] = [];
    if (request.purpose === 'settings' && agentId) {
      const defaults = getAgentConfig(agentId)?.config.defaultSkills;
      if (Array.isArray(defaults) && defaults.length) {
        uninstalledCache ??= getAllUninstalledCloudSkills();
        restorable = [...new Set(defaults)].filter(
          (name): name is string => typeof name === 'string' && uninstalledCache!.has(name),
        );
      }
    }
    return {
      skills: [...result.values()].sort((a, b) => a.name.localeCompare(b.name)),
      incomplete: inventory.errors.length > 0,
      restorable,
    };
  }
  return {
    purpose: request.purpose,
    inventory,
    incomplete: inventory.errors.length > 0,
    errors: inventory.errors,
    byAgent,
    counts,
    resolveAgent,
    viewFor,
  };
}

// Validate before persisting the message. Hand the same resolved definitions
// to the SDK so a queued selection cannot be rebound by a second discovery.
export async function prepareSkillQuery(workingDirectory: string | undefined, agentId: string | undefined,
  name: string, expectedSource: string) {
  const directory = resolveWorkingDirectory([{ path: workingDirectory, source: 'requested' }]);
  const snapshot = await resolve({ cwd: directory.path, agentIds: [agentId], purpose: 'query' });
  const main = snapshot.resolveAgent(agentId);
  const selected = main.rows.find(row => row.name === name && row.effective);
  if (!selected || sourceId(selected) !== expectedSource) return;
  return { directory, inventory: snapshot.inventory, main, resolveAgent: snapshot.resolveAgent };
}

export type PreparedSkillQuery = NonNullable<Awaited<ReturnType<typeof prepareSkillQuery>>>;

export async function resolveSkillView(options: ResolveSkillsOptions = {}) {
  const snapshot = await resolve({
    cwd: options.cwd,
    agentIds: [options.agentId],
    purpose: options.view === 'invocation' ? 'menu' : 'settings',
    includeContent: options.includeContent,
    extraUserSkillDirs: options.extraUserSkillDirs,
  });
  const { skills, incomplete } = await snapshot.viewFor(options.agentId, {
    enabledOnly: options.enabledOnly,
    includeContent: options.includeContent,
  });
  return { skills, incomplete };
}

export async function resolveSkills(options: ResolveSkillsOptions = {}) {
  return (await resolveSkillView(options)).skills;
}
