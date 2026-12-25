import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  cloudSkillSettingKey, flushObservedLegacyDeclarations, getCloudSkill, getDb,
  isManagedCloudSkill, readLegacySkillImports, upsertLegacySkillImport,
  type CloudSkillRecord, type LegacySkillImportRecord,
} from '@/lib/db';
import { resolveDataDirectory } from './data-directory';
import {
  getManagedSkillPackagesDir, hashSkillTree, isValidSkillName, managedStagingDir, managedVersionRootPath,
  portableSkillLinks, validateManagedSkillRoot,
} from './managed-skill-storage';
import { discoverSkills } from './skill-resolver';
import { discoverZeronePackages } from './skill-discovery';
import { cloudDirectoryState, readSkillVersion, skillTargetId } from './skill-installation';
import { getZeroneSkillsDir } from './skill-scanner';

export class SkillMigrationConflictError extends Error {
  code = 'MIGRATION_CONFLICT';
  constructor(message = 'Skill migration state changed; preview again before applying') {
    super(message);
    this.name = 'SkillMigrationConflictError';
  }
}

export interface LegacyPackageCandidate {
  kind: 'registered' | 'marker-only';
  name: string;
  directory: string;
  targetId: string;
  fingerprint: string;
  markerVersion: string | null;
  directoryState: 'owned' | 'legacy';
  declarations: string[];
  requiresConfirmation: boolean;
  eligible: boolean;
  reason?: string;
  alreadyImported: boolean;
}

export interface StaleLegacyImport {
  targetId: string;
  skillName: string;
  originalPath: string;
  reason: 'changed' | 'missing';
}

export interface SkillMigrationPreview {
  revision: string;
  packages: LegacyPackageCandidate[];
  staleImports: StaleLegacyImport[];
  preferences: {
    explicitGrantRows: number;
    explicitDisableRows: number;
    legacyDisableRows: number;
    resetRows: number;
    pendingDisableRows: number;
    uninstallArchiveRows: number;
  };
  pendingCount: number;
  hasPendingChanges: boolean;
  alreadyMigrated: boolean;
}

export interface SkillMigrationResult {
  dryRun?: boolean;
  noChanges?: boolean;
  backupPath?: string;
  backupDigest?: string;
  migrated: Array<{
    name: string;
    kind: LegacyPackageKind;
    targetId: string;
    packageId: string;
    versionId: string;
    revision: number;
    declarations: string[];
    originalPath: string;
  }>;
  failed: Array<{ name: string; targetId: string; reason: string }>;
  skipped: Array<{ name: string; targetId: string; reason: string }>;
}

type LegacyPackageKind = 'registered' | 'marker-only';

export interface ApplySkillMigrationOptions {
  expectedRevision?: string;
  confirmTargets?: string[];
  dryRun?: boolean;
}

const BACKUP_TABLES = [
  'cloud_skills',
  'cloud_skill_versions',
  'cloud_skill_uninstalls',
  'agent_skills',
  'pending_skill_disables',
  'uninstalled_pending_skill_disables',
  'uninstalled_skill_choices',
  'uninstalled_skill_disables',
  'legacy_installation_declarations',
  'legacy_skill_resets',
  'legacy_skill_imports',
] as const;

type BackupTables = Record<string, Array<Record<string, unknown>>>;

function readBackupTables(): BackupTables {
  const db = getDb();
  const tables: BackupTables = {};
  for (const table of BACKUP_TABLES) {
    tables[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid ASC`).all() as Array<Record<string, unknown>>;
  }
  return tables;
}

function tableDigest(tables: BackupTables): string {
  return createHash('sha256').update(JSON.stringify(tables)).digest('hex');
}

function backupDirectory(): string {
  return path.join(resolveDataDirectory(), 'skill-backups');
}

function writeMigrationBackup(): { path: string; digest: string } {
  const tables = readBackupTables();
  const digest = tableDigest(tables);
  const dir = backupDirectory();
  fs.mkdirSync(dir, { recursive: true });
  const safeStamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `skill-migration-${safeStamp}-${randomUUID().slice(0, 8)}.json`);
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    createdAt: new Date().toISOString(),
    digest,
    tables,
  }, null, 2), { flag: 'wx' });
  return { path: file, digest };
}

export function verifySkillMigrationBackup(filePath: string): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      version?: unknown; digest?: unknown; tables?: BackupTables;
    };
    if (parsed.version !== 1 || typeof parsed.digest !== 'string' || !parsed.tables) return false;
    return tableDigest(parsed.tables) === parsed.digest;
  } catch {
    return false;
  }
}

function allCloudSkillRecords(): CloudSkillRecord[] {
  const names = getDb().prepare('SELECT skill_name AS name FROM cloud_skills ORDER BY skill_name ASC')
    .all() as Array<{ name: string }>;
  return names.map(row => getCloudSkill(row.name)).filter((row): row is CloudSkillRecord => !!row);
}

function preferenceCounts(): SkillMigrationPreview['preferences'] {
  const db = getDb();
  const count = (sql: string) => Number(db.prepare(sql).pluck().get() ?? 0);
  return {
    explicitGrantRows: count('SELECT COUNT(*) FROM agent_skills WHERE preference_locked = 1 AND enabled = 1'),
    explicitDisableRows: count('SELECT COUNT(*) FROM agent_skills WHERE preference_locked = 1 AND enabled = 0'),
    legacyDisableRows: count('SELECT COUNT(*) FROM agent_skills WHERE preference_locked = 0 AND enabled = 0'),
    resetRows: count('SELECT COUNT(*) FROM legacy_skill_resets'),
    pendingDisableRows: count('SELECT COUNT(*) FROM pending_skill_disables'),
    uninstallArchiveRows: count('SELECT COUNT(*) FROM cloud_skill_uninstalls'),
  };
}

function staleImportInfo(imports: LegacySkillImportRecord[]): StaleLegacyImport[] {
  const stale: StaleLegacyImport[] = [];
  for (const entry of imports) {
    if (!fs.existsSync(entry.originalPath)) {
      stale.push({ targetId: entry.targetId, skillName: entry.skillName, originalPath: entry.originalPath, reason: 'missing' });
      continue;
    }
    try {
      const targetId = skillTargetId({ dir: entry.originalPath, source: 'cloud' });
      const fingerprint = hashSkillTree(entry.originalPath);
      if (targetId !== entry.targetId || fingerprint !== entry.contentFingerprint) {
        stale.push({ targetId: entry.targetId, skillName: entry.skillName, originalPath: entry.originalPath, reason: 'changed' });
      }
    } catch {
      stale.push({ targetId: entry.targetId, skillName: entry.skillName, originalPath: entry.originalPath, reason: 'missing' });
    }
  }
  return stale;
}

/** Read-only migration preview. Never writes files, observations or database rows. */
export async function previewSkillMigration(): Promise<SkillMigrationPreview> {
  const root = getZeroneSkillsDir();
  const packages = await discoverZeronePackages();
  const records = allCloudSkillRecords();
  const imports = readLegacySkillImports();
  const packagesById = new Map(imports.map(entry => [entry.targetId, entry]));
  const candidates: LegacyPackageCandidate[] = [];

  if (fs.existsSync(root)) {
    const entries = fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory() || !isValidSkillName(entry.name)) continue;
      const name = entry.name;
      const directory = path.join(root, name);
      const record = records.find(row => row.skillName === name) ?? null;
      if (isManagedCloudSkill(record)) continue;
      const marker = readSkillVersion(name) ?? null;
      const declarations = [...(packages.get(name)?.names ?? [])].sort();

      if (record) {
        const state = cloudDirectoryState(record);
        if (state !== 'owned' && state !== 'legacy') continue;
        const targetId = skillTargetId({ dir: directory, source: 'cloud' });
        if (!targetId) continue;
        const fingerprint = hashSkillTree(directory);
        const imported = packagesById.get(targetId);
        const alreadyImported = !!imported && imported.contentFingerprint === fingerprint;
        const eligible = declarations.length > 0;
        candidates.push({
          kind: 'registered',
          name,
          directory,
          targetId,
          fingerprint,
          markerVersion: marker,
          directoryState: state,
          declarations,
          requiresConfirmation: false,
          eligible,
          ...(eligible ? {} : { reason: 'No valid skill declaration' }),
          alreadyImported,
        });
        continue;
      }

      if (!marker) continue;
      const targetId = skillTargetId({ dir: directory, source: 'cloud' });
      if (!targetId) continue;
      const fingerprint = hashSkillTree(directory);
      const imported = packagesById.get(targetId);
      const alreadyImported = !!imported && imported.contentFingerprint === fingerprint;
      const eligible = declarations.length > 0;
      candidates.push({
        kind: 'marker-only',
        name,
        directory,
        targetId,
        fingerprint,
        markerVersion: marker,
        directoryState: 'legacy',
        declarations,
        requiresConfirmation: true,
        eligible,
        ...(eligible ? {} : { reason: 'No valid skill declaration' }),
        alreadyImported,
      });
    }
  }

  const work = candidates.filter(candidate => !candidate.alreadyImported);
  const pendingCount = work.filter(candidate => candidate.eligible
    && (candidate.kind === 'registered' || !candidate.requiresConfirmation)).length;
  return {
    revision: tableDigest(readBackupTables()),
    packages: candidates,
    staleImports: staleImportInfo(imports),
    preferences: preferenceCounts(),
    pendingCount,
    hasPendingChanges: work.some(candidate => candidate.eligible),
    alreadyMigrated: work.length === 0 && imports.length > 0,
  };
}

function allAgentIds(): string[] {
  const rows = getDb().prepare(`
    SELECT DISTINCT agent_id AS agentId FROM agent_skills
    UNION SELECT agent_id FROM agent_configs
    UNION SELECT agent_id FROM pending_skill_disables
    UNION SELECT agent_id FROM uninstalled_pending_skill_disables
    UNION SELECT agent_id FROM uninstalled_skill_choices
    UNION SELECT agent_id FROM uninstalled_skill_disables
    UNION SELECT agent_id FROM legacy_skill_resets
  `).all() as Array<{ agentId: string | null }>;
  return rows.map(row => row.agentId).filter((id): id is string => typeof id === 'string' && id.length > 0);
}

type PreferenceDecision = { value: boolean; source: 'explicit' | 'legacy' };

function decisionForRegistered(
  member: Awaited<ReturnType<typeof discoverSkills>>,
  candidate: LegacyPackageCandidate,
  oldKey: string,
  agentId: string,
): PreferenceDecision | undefined {
  const { rows } = member.resolve(agentId);
  const row = rows.find(item => item.isCloud && item.settingKey === oldKey);
  if (row?.preference === undefined) return undefined;
  return { value: row.preference, source: row.preferenceSource === 'explicit' ? 'explicit' : 'legacy' };
}

function preferenceDecisionForMarker(
  candidate: LegacyPackageCandidate,
  commands: string[],
  pendingAgents: Set<string>,
  agentId: string,
): PreferenceDecision | undefined {
  const names = [...new Set([candidate.name, ...candidate.declarations, ...commands])];
  const rows = getDb().prepare(`
    SELECT enabled, preference_locked AS locked FROM agent_skills
    WHERE agent_id = ? AND skill_name IN (SELECT value FROM json_each(?))
    ORDER BY preference_locked DESC, enabled ASC
  `).all(agentId, JSON.stringify(names)) as Array<{ enabled: number; locked: number }>;
  if (rows.some(row => row.locked === 1 && row.enabled === 0)) return { value: false, source: 'explicit' };
  if (rows.some(row => row.locked === 1 && row.enabled === 1)) return { value: true, source: 'explicit' };
  if (rows.some(row => row.locked === 0 && row.enabled === 0) || pendingAgents.has(agentId)) {
    return { value: false, source: 'legacy' };
  }
  return undefined;
}

function writePreferenceDecision(agentId: string, newKey: string, decision: PreferenceDecision | undefined): void {
  if (!decision) return;
  const db = getDb();
  if (decision.source === 'explicit') {
    db.prepare(`
      INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked)
      VALUES (?, ?, ?, 1)
      ON CONFLICT(agent_id, skill_name) DO UPDATE SET enabled = excluded.enabled, preference_locked = 1
    `).run(agentId, newKey, decision.value ? 1 : 0);
    return;
  }
  if (decision.value) return;
  db.prepare(`
    INSERT INTO agent_skills (agent_id, skill_name, enabled, preference_locked)
    VALUES (?, ?, 0, 0)
    ON CONFLICT(agent_id, skill_name) DO UPDATE SET enabled = 0 WHERE preference_locked = 0
  `).run(agentId, newKey);
}

interface StagedMigrationPlan {
  candidate: LegacyPackageCandidate;
  record: CloudSkillRecord | null;
  packageId: string;
  versionId: string;
  versionDir: string;
  packageDir: string;
  stagedVersionDir: string;
  rootPath: string;
  treeHash: string;
  declarations: string[];
  commands: string[];
  newKey: string;
  decisions: Map<string, PreferenceDecision>;
}

function newManagedSettingKey(record: CloudSkillRecord | null, name: string): string {
  if (record?.settingKey && record.settingKey !== record.skillName) return record.settingKey;
  return `cloud:legacy:${name}`;
}

/** Explicit, backup-first migration of legacy packages into managed storage. */
export async function applySkillMigration(options: ApplySkillMigrationOptions = {}): Promise<SkillMigrationResult> {
  const preview = await previewSkillMigration();
  if (options.expectedRevision !== undefined && options.expectedRevision !== preview.revision) {
    throw new SkillMigrationConflictError();
  }
  const confirm = new Set(options.confirmTargets ?? []);
  const registered = preview.packages.filter(candidate => candidate.kind === 'registered' && !candidate.alreadyImported);
  const markerConfirmed = preview.packages.filter(candidate => candidate.kind === 'marker-only'
    && !candidate.alreadyImported && confirm.has(candidate.targetId));
  const markerSkipped = preview.packages.filter(candidate => candidate.kind === 'marker-only'
    && !candidate.alreadyImported && !confirm.has(candidate.targetId));
  const selected = [...registered, ...markerConfirmed];
  const failed: SkillMigrationResult['failed'] = [];
  const skipped: SkillMigrationResult['skipped'] = markerSkipped.map(candidate => ({
    name: candidate.name,
    targetId: candidate.targetId,
    reason: 'Confirmation required for marker-only legacy package',
  }));

  if (options.dryRun) {
    return {
      dryRun: true,
      migrated: selected.filter(candidate => candidate.eligible).map(candidate => ({
        name: candidate.name,
        kind: candidate.kind,
        targetId: candidate.targetId,
        packageId: '',
        versionId: '',
        revision: 0,
        declarations: candidate.declarations,
        originalPath: candidate.directory,
      })),
      failed: selected.filter(candidate => !candidate.eligible).map(candidate => ({
        name: candidate.name, targetId: candidate.targetId, reason: candidate.reason ?? 'No valid skill declaration',
      })),
      skipped,
    };
  }

  const eligible = selected.filter(candidate => {
    if (candidate.eligible) return true;
    failed.push({ name: candidate.name, targetId: candidate.targetId, reason: candidate.reason ?? 'No valid skill declaration' });
    return false;
  });
  if (!eligible.length) {
    return { noChanges: true, migrated: [], failed, skipped };
  }

  // Capture legacy preference decisions from the current unified resolver
  // before any directory or row changes. Reads are in-memory observations only.
  const member = await discoverSkills();
  const agents = allAgentIds();
  const staged: StagedMigrationPlan[] = [];
  const packagesDir = getManagedSkillPackagesDir();
  const stagingDirs: string[] = [];

  try {
    for (const candidate of eligible) {
      const record = candidate.kind === 'registered' ? getCloudSkill(candidate.name) : null;
      if (candidate.kind === 'registered' && (!record || isManagedCloudSkill(record))) {
        failed.push({ name: candidate.name, targetId: candidate.targetId, reason: 'Legacy package state changed' });
        continue;
      }
      const packageId = `pkg-${randomUUID()}`;
      const versionId = randomUUID();
      const versionDir = path.join(packagesDir, packageId, versionId);
      const packageDir = path.dirname(versionDir);
      const finalRoot = managedVersionRootPath(packageId, versionId);
      const staging = managedStagingDir();
      stagingDirs.push(staging);
      try {
        const stagedRoot = path.join(staging, 'version', 'root');
        const stagedPackage = path.join(stagedRoot, candidate.name);
        fs.mkdirSync(stagedRoot, { recursive: true });
        fs.cpSync(candidate.directory, stagedPackage, {
          recursive: true,
          force: false,
          errorOnExist: true,
          verbatimSymlinks: true,
        });
        if (!portableSkillLinks(stagedPackage)) {
          failed.push({ name: candidate.name, targetId: candidate.targetId, reason: 'Package links must stay inside the package' });
          continue;
        }
        const manifest = await validateManagedSkillRoot(stagedRoot);
        if (!manifest) {
          failed.push({ name: candidate.name, targetId: candidate.targetId, reason: 'No valid skill declaration' });
          continue;
        }
        const declarations = [...new Set(manifest.declarations)].sort();
        const commands = [...new Set(manifest.commands)].sort();
        const decisions = new Map<string, PreferenceDecision>();
        const pendingRows = getDb().prepare(
          'SELECT agent_id AS agentId FROM pending_skill_disables WHERE target_id = ?',
        ).all(candidate.targetId) as Array<{ agentId: string }>;
        const pendingAgents = new Set(pendingRows.map(row => row.agentId));
        if (candidate.kind === 'registered' && record) {
          const oldKey = cloudSkillSettingKey(record);
          for (const agentId of agents) {
            let decision = decisionForRegistered(member, candidate, oldKey, agentId);
            // A staged pending declaration lacks a visible row; still preserve
            // explicit package opt-outs for that installation unless granted.
            if (decision?.source !== 'explicit' && pendingAgents.has(agentId)) {
              decision = { value: false, source: 'legacy' };
            }
            if (decision) decisions.set(agentId, decision);
          }
        } else {
          for (const agentId of agents) {
            const decision = preferenceDecisionForMarker(candidate, commands, pendingAgents, agentId);
            if (decision) decisions.set(agentId, decision);
          }
        }
        staged.push({
          candidate,
          record,
          packageId,
          versionId,
          versionDir,
          packageDir,
          stagedVersionDir: path.join(staging, 'version'),
          rootPath: path.relative(packagesDir, finalRoot),
          treeHash: hashSkillTree(stagedRoot),
          declarations,
          commands,
          newKey: newManagedSettingKey(record, candidate.name),
          decisions,
        });
      } catch (error) {
        failed.push({
          name: candidate.name,
          targetId: candidate.targetId,
          reason: error instanceof Error ? error.message : 'Failed to stage legacy package',
        });
      }
    }

    if (!staged.length) {
      return { noChanges: true, migrated: [], failed, skipped };
    }

    // Backup all migration-relevant tables before any original DB or data mutation.
    const backup = writeMigrationBackup();
    const moved: StagedMigrationPlan[] = [];
    let committed = false;
    try {
      for (const plan of staged) {
        fs.mkdirSync(plan.packageDir, { recursive: true });
        fs.renameSync(plan.stagedVersionDir, plan.versionDir);
        moved.push(plan);
      }
      const migrated: SkillMigrationResult['migrated'] = [];
      const run = getDb().transaction(() => {
        flushObservedLegacyDeclarations(getDb());
        const db = getDb();
        for (const plan of staged) {
          const existing = plan.record;
          const markerVersion = plan.candidate.markerVersion;
          let revision = 1;
          if (existing) {
            const updated = db.prepare(`
              UPDATE cloud_skills
              SET setting_key = ?, legacy_package = 0, package_id = ?, active_version_id = ?,
                  installation_id = ?, command_names = ?, revision = revision + 1,
                  updated_at = datetime('now')
              WHERE skill_name = ? AND package_id IS NULL AND revision = ?
            `).run(plan.newKey, plan.packageId, plan.versionId, `managed:${plan.versionId}`,
              JSON.stringify(plan.commands), plan.candidate.name, existing.revision);
            if (updated.changes !== 1) throw new SkillMigrationConflictError();
            revision = existing.revision + 1;
          } else {
            // Marker-only packages are ordinary managed packages after explicit
            // confirmation: leave type NULL so unbound Agents do not treat
            // them as opt-in experts.
            db.prepare(`
              INSERT INTO cloud_skills (
                skill_name, file_hash, type, setting_key, installation_id, command_names,
                installed_at, updated_at, package_id, active_version_id, version_choice, revision,
                legacy_package
              ) VALUES (?, NULL, NULL, ?, ?, ?, datetime('now'), datetime('now'), ?, ?, NULL, 1, 0)
            `).run(plan.candidate.name, plan.newKey, `managed:${plan.versionId}`,
              JSON.stringify(plan.commands), plan.packageId, plan.versionId);
          }
          db.prepare(`
            INSERT INTO cloud_skill_versions (
              version_id, skill_name, package_id, version, file_hash, root_path,
              declarations, commands, tree_hash
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(plan.versionId, plan.candidate.name, plan.packageId, markerVersion,
            existing?.fileHash ?? null, plan.rootPath, JSON.stringify(plan.declarations),
            JSON.stringify(plan.commands), plan.treeHash);
          upsertLegacySkillImport({
            targetId: plan.candidate.targetId,
            skillName: plan.candidate.name,
            originalPath: plan.candidate.directory,
            contentFingerprint: plan.candidate.fingerprint,
            packageId: plan.packageId,
            versionId: plan.versionId,
          });
          for (const [agentId, decision] of plan.decisions) {
            writePreferenceDecision(agentId, plan.newKey, decision);
          }
          migrated.push({
            name: plan.candidate.name,
            kind: plan.candidate.kind,
            targetId: plan.candidate.targetId,
            packageId: plan.packageId,
            versionId: plan.versionId,
            revision,
            declarations: plan.declarations,
            originalPath: plan.candidate.directory,
          });
        }
      });
      run.immediate();
      committed = true;
      return { backupPath: backup.path, backupDigest: backup.digest, migrated, failed, skipped };
    } catch (error) {
      if (!committed) {
        for (const plan of moved) {
          fs.rmSync(plan.versionDir, { recursive: true, force: true });
        }
        for (const plan of moved) {
          try {
            if (fs.existsSync(plan.packageDir) && !fs.readdirSync(plan.packageDir).length) fs.rmdirSync(plan.packageDir);
          } catch {
            // Non-fatal cleanup.
          }
        }
      }
      throw error;
    }
  } finally {
    for (const staging of stagingDirs) {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
}
