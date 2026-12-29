import { lstatSync, realpathSync } from 'node:fs';
import { readFile } from 'fs/promises';
import path from 'path';
import { defaultRegistry, loadSkillsFromFilesystem, type SkillDefinition } from '@zerone-agent/agent-sdk';
import {
  cloudSkillSettingKey, getAgentConfig, getAllActiveManagedSkills, getAllCloudSkills, getAllUninstalledCloudSkills,
  getCloudSkill, getUninstalledCloudSkillType, isManagedCloudSkill, observeLegacyDeclarations, readLegacyInstallationDeclarations, readLegacySkillImports,
  readLegacySkillResets, readPendingSkillDisables, readSkillPreferences, getDb, managedTargetId,
} from '@/lib/db';
import { discoverZeronePackages } from './skill-discovery';
import { hashSkillTree, isManagedRootUsable, resolveManagedRootPath } from './managed-skill-storage';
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
  isExpert?: boolean;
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
  | 'uninstall-preview';

export interface ResolveSnapshotRequest {
  cwd?: string;
  agentIds?: readonly (string | undefined)[];
  purpose: SkillResolvePurpose;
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
  missing?: boolean;
  uninstalled: boolean;
  hash: string | null;
  version?: string;
  pinnedVersion?: string | null;
  type?: string | null;
}

export interface InstalledCloudSkillsResolution {
  installedPackages: InstalledCloudSkillSummary[];
  statusOf(names: readonly string[]): CloudSkillInstallStatus[];
}

export interface SkillSnapshotResolution {
  purpose: SkillResolvePurpose;
  inventory: Awaited<ReturnType<typeof discoverSkills>>;
  incomplete: boolean;
  counts: Record<string, string[]>;
  resolveAgent(agentId?: string): { skills: SkillDefinition[]; rows: ResolvedSkill[] };
  viewFor(agentId?: string, options?: { enabledOnly?: boolean; includeContent?: boolean }): Promise<{
    skills: ResolvedSkill[];
    incomplete: boolean;
    restorable: string[];
    restorableTypes?: Record<string, string | null>;
  }>;
}

const PURPOSE_POLICY: Record<SkillResolvePurpose, {
  includeProject: boolean;
  invocation: boolean;
  includeRestorable: boolean;
}> = {
  query: { includeProject: true, invocation: false, includeRestorable: false },
  menu: { includeProject: true, invocation: true, includeRestorable: false },
  settings: { includeProject: false, invocation: false, includeRestorable: true },
  counts: { includeProject: false, invocation: false, includeRestorable: false },
  'uninstall-preview': { includeProject: false, invocation: false, includeRestorable: false },
};

export interface ResolveSkillsOptions {
  agentId?: string;
  cwd?: string;
  enabledOnly?: boolean;
  includeContent?: boolean;
  view?: 'settings' | 'invocation';
  /** Additional user-level directories. Primarily useful for isolated callers and tests. */
  extraUserSkillDirs?: string[];
}

export function isIgnorableSkillScanError(error: NodeJS.ErrnoException, roots: ReadonlySet<string>): boolean {
  if (error.code === 'ENOENT') {
    if (error.path) {
      if (roots.has(path.resolve(error.path))) return true;
      if (path.basename(error.path).toLowerCase() === 'skill.md') return true;
    }
    if (/SKILL\.md/i.test(error.message)) return true;
  }
  if (!error.code && (
    error.name === 'YAMLParseError'
    || /^Invalid YAML frontmatter:/i.test(error.message)
    || /^Invalid SKILL\.md format:/i.test(error.message)
    || /^SKILL\.md must have a description field/i.test(error.message)
  )) {
    return true;
  }
  return false;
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
  const managedActive = getAllActiveManagedSkills();
  const managedRoots = managedActive.flatMap(({ record, version }) => {
    const root = resolveManagedRootPath(version.rootPath);
    return root ? [{ root, pkg: record.skillName }] : [];
  });
  const { errors: scanErrors } = await loadSkillsFromFilesystem(cwd || process.cwd(), project ? ['user', 'project'] : ['user'],
    { extraUserSkillDirs: [...dirs, ...managedRoots.map(entry => entry.root)] }, registry);
  // An optional root that has never been created or a missing SKILL.md is skipped silently.
  const errors = scanErrors.filter((error: NodeJS.ErrnoException) => !isIgnorableSkillScanError(error, roots));
  const records = getAllCloudSkills();
  const cloud = new Map(records.map(row => [row.skillName, row]));
  const managedByName = new Map(managedActive.map(entry => [entry.record.skillName, entry]));
  const imports = readLegacySkillImports();
  const ignoredImportCache = new Map<string, boolean>();
  function unchangedImportedCopy(originalPath: string, expectedTargetId: string, expectedFingerprint: string) {
    const cached = ignoredImportCache.get(originalPath);
    if (cached !== undefined) return cached;
    let ignored = false;
    try {
      const targetId = skillTargetId({ dir: originalPath, source: 'cloud' });
      if (targetId === expectedTargetId && hashSkillTree(originalPath) === expectedFingerprint) ignored = true;
    } catch {
      ignored = false;
    }
    ignoredImportCache.set(originalPath, ignored);
    return ignored;
  }
  function isIgnoredImportedDeclaration(skill: SkillDefinition) {
    const location = skill.location;
    if (!location || !imports.length) return false;
    return imports.some(entry => (
      (location === entry.originalPath || location.startsWith(entry.originalPath + path.sep))
      && unchangedImportedCopy(entry.originalPath, entry.targetId, entry.contentFingerprint)
    ));
  }
  const { declarations, localNames, aliases } = registry.inspectInstallations(
    records, managedRoots, isIgnoredImportedDeclaration,
  );
  // Reading ambiguous legacy opt-outs is conservative. Only the smaller
  // aliases set from inspectInstallations can be moved or deleted.
  const legacyNames = new Map<string, Set<string>>();
  for (const record of records) {
    if (!isManagedCloudSkill(record) && (record.legacyPackage || record.settingKey === record.skillName)) {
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
    observeLegacyDeclarations(getDb(), newDeclarations);
  }
  const versions = new Map<string, string>();
  for (const row of records) {
    const managed = managedByName.get(row.skillName);
    const version = managed
      ? (managed.version.version ?? row.fileHash ?? undefined)
      : ((!isManagedCloudSkill(row) && isCloudDirectory(row) ? readSkillVersion(row.skillName) : undefined) ?? row.fileHash ?? undefined);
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
    // A legacy .version marker next to an active managed package (or with
    // no cloud record) is not auto-claimed. If it was imported and unchanged
    // it was filtered above; any newly changed copy is re-verified here.
    if (folder && (!cloud.has(folder) || isManagedCloudSkill(cloud.get(folder))) && !checked.has(folder)) {
      checked.add(folder);
      if (readSkillVersion(folder)) pending.add(folder);
    }
    const extra = skill.location && extraUserSkillDirs.some(dir => skill.location!.startsWith(path.resolve(dir) + path.sep));
    const managed = !!pkg && isManagedCloudSkill(cloud.get(pkg));
    const key = pkg ? packages.get(pkg)! : folder && pending.has(folder) ? 'pending:' + folder : skill.name;
    candidates.push({ skill, pkg, key,
      source: managed ? 'cloud' : extra ? 'zerone' : 'global', rank: pkg ? 3 : extra ? 2 : 1 });
  }
  for (const skill of registry.projects) {
    candidates.push({ skill, key: skill.name, source: 'project', rank: 4 });
  }
  // Keep known commands reserved while a published package is unreadable.
  // Only uninstalling it or publishing a different manifest releases them.
  const reserved = new Set<string>();
  for (const record of records) {
    if (!record.commandNames || (!isManagedCloudSkill(record) && cloudDirectoryState(record) === 'replaced')) continue;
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
      const isExpert = !project && !!pkg && cloud.get(pkg)?.type === 'expert';
      const decision = isExpert ? choice(key, pkg) : undefined;
      const preference = decision?.value;
      const enabled = !isExpert || (preference ?? bindings.has(pkg));
      const skill = candidate && definitions.get(candidate);
      const reason = !candidate ? 'missing' : candidate.source === 'zerone' && cloudPackageName(candidate.skill, pending) ? 'unconfirmed'
        : conflicts.has(candidate.skill.name) ? 'conflict' : !skill ? 'shadowed'
        : restricted || skill.userInvocable === false || (skill.isEnabled && !skill.isEnabled()) ? 'restricted' : undefined;
      const effective = enabled && !reason;
      if (effective && skill) skills.push(skill);
      rows.push({
        name: candidate?.skill.name ?? pkg!, settingKey: key, isCloud: !!pkg,
        ...(isExpert ? { isExpert: true } : {}),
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
      if (!present.has(pkg) && (isManagedCloudSkill(cloud.get(pkg)) || !localNames.has(pkg))) append(key, pkg);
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

// Single-scan batched check for installed cloud packages and update status.
export async function resolveInstalledCloudSkills(): Promise<InstalledCloudSkillsResolution> {
  const packages = await discoverZeronePackages();
  const managedActive = getAllActiveManagedSkills();
  const managedByName = new Map(managedActive.map(entry => [entry.record.skillName, entry]));
  const managedUsable = new Map(managedActive.map(entry => [
    entry.record.skillName,
    isManagedRootUsable(entry.version.rootPath).usable,
  ]));
  const records = getAllCloudSkills();
  const byName = new Map(records.map(record => [record.skillName, record]));
  const uninstalled = getAllUninstalledCloudSkills();
  const states = new Map(records.map(record => [record.skillName, cloudDirectoryState(record)]));
  // Unchanged imported legacy copies are excluded from discovery even after
  // their managed package is uninstalled; they must not look installed again.
  const importsByPath = new Map(readLegacySkillImports().map(entry => [entry.originalPath, entry]));
  for (const name of [...packages.keys()]) {
    const dir = path.join(getZeroneSkillsDir(), name);
    const entry = importsByPath.get(dir);
    if (!entry) continue;
    try {
      if (skillTargetId({ dir, source: 'cloud' }) === entry.targetId
        && hashSkillTree(dir) === entry.contentFingerprint) {
        packages.delete(name);
      }
    } catch {
      // A missing/changed copy is not an unchanged imported package.
    }
  }
  const installedPackages: InstalledCloudSkillSummary[] = records
    .filter(record => {
      if (isManagedCloudSkill(record)) return !!managedUsable.get(record.skillName);
      const state = states.get(record.skillName);
      return packages.has(record.skillName) && (state === 'owned' || state === 'legacy');
    })
    .map(record => ({
      name: record.skillName,
      fileHash: managedByName.get(record.skillName)?.version.fileHash ?? record.fileHash,
      installedAt: record.installedAt,
      updatedAt: record.updatedAt,
    }));
  return {
    installedPackages,
    statusOf(names: readonly string[]) {
      return names.map(name => {
        const managed = managedByName.get(name);
        const record = byName.get(name);
        const state = record ? states.get(name) : undefined;
        const activeUsable = managed ? !!managedUsable.get(name) : false;
        const installed = activeUsable
          || (!!record && !isManagedCloudSkill(record) && packages.has(name) && (state === 'owned' || state === 'legacy'))
          || (!record && packages.has(name));
        const missing = !!managed && !activeUsable;
        return {
          name,
          installed,
          ...(missing ? { missing: true } : {}),
          uninstalled: uninstalled.has(name),
          hash: installed ? (managed ? managed.version.fileHash ?? record?.fileHash ?? null : record?.fileHash ?? null) : null,
          version: managed
            ? (activeUsable ? managed.version.version ?? record?.fileHash ?? undefined : undefined)
            : ((!record || (state === 'owned' && !record.fileHash)) && packages.has(name) ? readSkillVersion(name) : undefined),
          ...(managed ? { pinnedVersion: record?.versionChoice ?? null } : {}),
          ...(record ? { type: record.type ?? null } : {}),
        };
      });
    },
  };
}

// Unified read-only snapshot shared by Query, settings, counts, menus, and uninstall previews.
export async function resolveSkillSnapshot(request: ResolveSnapshotRequest): Promise<SkillSnapshotResolution> {
  const policy = PURPOSE_POLICY[request.purpose];
  const inventory = await discoverSkills({
    cwd: policy.includeProject ? request.cwd : undefined,
    extraUserSkillDirs: request.extraUserSkillDirs,
  });
  const cache = new Map<string | undefined, { skills: SkillDefinition[]; rows: ResolvedSkill[] }>();
  function resolveAgent(agentId?: string) {
    const existing = cache.get(agentId);
    if (existing) return existing;
    const resolved = inventory.resolve(agentId);
    cache.set(agentId, resolved);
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
  const recordsByName = new Map(inventory.records.map(record => [record.skillName, record]));
  let uninstalledCache: Set<string> | undefined;
  async function viewFor(
    agentId?: string,
    options: { enabledOnly?: boolean; includeContent?: boolean } = {},
  ) {
    const { rows } = resolveAgent(agentId);
    const result = new Map<string, ResolvedSkill>();
    for (const raw of rows) {
      const row: ResolvedSkill = { ...raw };
      if ((policy.invocation || options.enabledOnly) && !row.effective) continue;
      if (!policy.invocation && row.isCloud) {
        row.name = names.get(row.settingKey)!;
      }
      if (policy.invocation) {
        row.skillSourceId = sourceId(row);
        if (!row.skillSourceId) continue;
      }
      if (options.includeContent && row.filePath) {
        const installation = locateSkillInstallation(row.filePath, row.isCloud);
        if (!policy.invocation && installation) {
          const record = row.isCloud ? recordsByName.get(names.get(row.settingKey)!) : undefined;
          row.targetId = isManagedCloudSkill(record) && record.activeVersionId
            ? managedTargetId({
              packageId: record.packageId,
              activeVersionId: record.activeVersionId,
              revision: record.revision,
            })
            : skillTargetId(installation);
        }
        try {
          row.content = await readFile(row.filePath, 'utf-8');
        } catch {
          row.reason = 'missing';
          row.effective = false;
          if (policy.invocation) continue;
        }
      } else if (options.includeContent && !policy.invocation && row.isCloud) {
        const record = recordsByName.get(names.get(row.settingKey)!);
        if (isManagedCloudSkill(record) && record.activeVersionId) {
          row.targetId = managedTargetId({
            packageId: record.packageId,
            activeVersionId: record.activeVersionId,
            revision: record.revision,
          });
        }
      } else {
        delete row.filePath;
      }
      const key = policy.invocation ? row.name : JSON.stringify([row.targetId, row.settingKey]);
      const previous = result.get(key);
      if (!previous || (!previous.effective && (row.effective || !row.reason))) result.set(key, row);
    }
    let restorable: string[] = [];
    const restorableTypes: Record<string, string | null> = {};
    if (policy.includeRestorable && agentId) {
      const defaults = getAgentConfig(agentId)?.config.defaultSkills;
      if (Array.isArray(defaults) && defaults.length) {
        uninstalledCache ??= getAllUninstalledCloudSkills();
        restorable = [...new Set(defaults)].filter((name): name is string => {
          if (typeof name !== 'string' || !uninstalledCache!.has(name)) return false;
          const storedType = getCloudSkill(name)?.type ?? getUninstalledCloudSkillType(name) ?? null;
          if (storedType === 'expert' || storedType == null) {
            restorableTypes[name] = storedType;
            return true;
          }
          return false;
        });
      }
    }
    return {
      skills: [...result.values()].sort((a, b) => a.name.localeCompare(b.name)),
      incomplete: inventory.errors.length > 0,
      restorable,
      ...(Object.keys(restorableTypes).length > 0 ? { restorableTypes } : {}),
    };
  }
  return {
    purpose: request.purpose,
    inventory,
    incomplete: inventory.errors.length > 0,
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
  const snapshot = await resolveSkillSnapshot({ cwd: directory.path, agentIds: [agentId], purpose: 'query' });
  const main = snapshot.resolveAgent(agentId);
  const selected = main.rows.find(row => row.name === name && row.effective);
  if (!selected || sourceId(selected) !== expectedSource) return;
  return { directory, inventory: snapshot.inventory, main, resolveAgent: snapshot.resolveAgent };
}

export type PreparedSkillQuery = NonNullable<Awaited<ReturnType<typeof prepareSkillQuery>>>;

export async function resolveSkillView(options: ResolveSkillsOptions = {}) {
  const snapshot = await resolveSkillSnapshot({
    cwd: options.cwd,
    agentIds: [options.agentId],
    purpose: options.view === 'invocation' ? 'menu' : 'settings',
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
