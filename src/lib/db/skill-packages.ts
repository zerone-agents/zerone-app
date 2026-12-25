import { randomUUID } from 'node:crypto';
import { getDb } from './connection';
import {
  getCloudSkill,
  isManagedCloudSkill,
  restoreCloudSkillPreferences,
  wasCloudSkillUninstalled,
  type CloudSkillRecord,
} from './cloud-skills';
import { flushObservedLegacyDeclarations } from './legacy-observations';

export class ManagedSkillConflictError extends Error {
  constructor(message = 'Skill publication conflict') {
    super(message);
    this.name = 'ManagedSkillConflictError';
  }
}

export class ManagedSkillInvalidRestoreError extends Error {
  constructor(message = 'Invalid restore agent') {
    super(message);
    this.name = 'ManagedSkillInvalidRestoreError';
  }
}

export interface ManagedSkillVersionRecord {
  versionId: string;
  skillName: string;
  packageId: string;
  version: string | null;
  fileHash: string | null;
  rootPath: string;
  declarations: string[];
  commands: string[];
  createdAt: string;
}

export interface ActiveManagedSkill {
  record: CloudSkillRecord & { packageId: string; activeVersionId: string; revision: number };
  version: ManagedSkillVersionRecord;
}

export function managedTargetId(record: { packageId: string; activeVersionId: string; revision: number }): string {
  return `managed:${record.packageId}:${record.activeVersionId}:${record.revision}`;
}

export function parseManagedTargetId(
  targetId: string,
): { packageId: string; activeVersionId: string; revision: number } | null {
  const parts = targetId.split(':');
  if (parts.length !== 4 || parts[0] !== 'managed') return null;
  const [, packageId, activeVersionId, rawRevision] = parts;
  const revision = Number(rawRevision);
  if (!packageId || !activeVersionId || !Number.isInteger(revision) || revision < 0) return null;
  return { packageId, activeVersionId, revision };
}

function parseArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function mapVersion(row: {
  versionId: string; skillName: string; packageId: string; version: string | null;
  fileHash: string | null; rootPath: string; declarations: string; commands: string; createdAt: string;
}): ManagedSkillVersionRecord {
  return {
    ...row,
    declarations: parseArray(row.declarations),
    commands: parseArray(row.commands),
  };
}

const selectVersions = `
  SELECT version_id AS versionId, skill_name AS skillName, package_id AS packageId,
         version, file_hash AS fileHash, root_path AS rootPath,
         declarations, commands, created_at AS createdAt
  FROM cloud_skill_versions
`;

export function getManagedSkillVersion(versionId: string): ManagedSkillVersionRecord | null {
  const row = getDb().prepare(`${selectVersions} WHERE version_id = ?`).get(versionId);
  return row ? mapVersion(row as Parameters<typeof mapVersion>[0]) : null;
}

export function getManagedSkillVersions(skillName: string): ManagedSkillVersionRecord[] {
  const rows = getDb().prepare(`${selectVersions} WHERE skill_name = ? ORDER BY created_at DESC, rowid DESC`)
    .all(skillName) as Parameters<typeof mapVersion>[0][];
  return rows.map(mapVersion);
}

export function getActiveManagedSkill(skillName: string): ActiveManagedSkill | null {
  const record = getCloudSkill(skillName);
  if (!isManagedCloudSkill(record) || !record.activeVersionId) return null;
  const version = getManagedSkillVersion(record.activeVersionId);
  if (!version || version.skillName !== skillName || version.packageId !== record.packageId) return null;
  return {
    record: record as ActiveManagedSkill['record'],
    version,
  };
}

export function getAllActiveManagedSkills(): ActiveManagedSkill[] {
  const rows = getDb().prepare(`
    SELECT skill_name AS skillName FROM cloud_skills
    WHERE package_id IS NOT NULL AND active_version_id IS NOT NULL
  `).all() as Array<{ skillName: string }>;
  const result: ActiveManagedSkill[] = [];
  for (const row of rows) {
    const active = getActiveManagedSkill(row.skillName);
    if (active) result.push(active);
  }
  return result;
}

export interface CommitManagedSkillVersionInput {
  name: string;
  packageId: string;
  versionId: string;
  existing: CloudSkillRecord | null;
  restoring: boolean;
  startRevision: number;
  expectedRevision?: number;
  automatic?: boolean;
  updateOnly?: boolean;
  restoreAgentId?: string;
  validateRestore?: () => boolean;
  fileHash?: string;
  type?: string;
  version?: string;
  nextVersionChoice: string | null;
  rootPath: string;
  declarations: string[];
  commands: string[];
}

export function commitManagedSkillVersion(
  input: CommitManagedSkillVersionInput,
): { revision: number; skipped?: boolean } {
  const db = getDb();
  const declarationsJson = JSON.stringify(input.declarations);
  const commandsJson = JSON.stringify(input.commands);
  const run = db.transaction(() => {
    if ((input.automatic || input.updateOnly) && wasCloudSkillUninstalled(input.name)) {
      return { revision: input.startRevision, skipped: true };
    }
    if (input.validateRestore && !input.validateRestore()) {
      throw new ManagedSkillInvalidRestoreError();
    }
    const current = getCloudSkill(input.name);
    if (wasCloudSkillUninstalled(input.name) !== input.restoring) throw new ManagedSkillConflictError();
    if (input.existing) {
      if (!isManagedCloudSkill(current) || current.packageId !== input.packageId
        || current.revision !== input.startRevision) throw new ManagedSkillConflictError();
    } else if (current) {
      throw new ManagedSkillConflictError();
    }
    if (input.expectedRevision !== undefined && (current?.revision ?? 0) !== input.expectedRevision) {
      throw new ManagedSkillConflictError();
    }
    // Every committed skill write transaction persists all read-only
    // legacy observations before mutating skill rows.
    flushObservedLegacyDeclarations(db);
    let revision: number;
    if (current) {
      const updated = db.prepare(`
        UPDATE cloud_skills
        SET file_hash = ?, type = COALESCE(?, type), command_names = ?,
            installation_id = ?, active_version_id = ?, version_choice = ?, revision = revision + 1,
            updated_at = datetime('now')
        WHERE skill_name = ? AND package_id = ? AND revision = ?
      `).run(input.fileHash ?? null, input.type ?? null, commandsJson, `managed:${input.versionId}`,
        input.versionId, input.nextVersionChoice, input.name, input.packageId, input.startRevision);
      if (updated.changes !== 1) throw new ManagedSkillConflictError();
      revision = input.startRevision + 1;
    } else {
      db.prepare(`
        INSERT INTO cloud_skills (
          skill_name, file_hash, type, setting_key, installation_id, command_names,
          installed_at, updated_at, package_id, active_version_id, version_choice, revision
        ) VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'), ?, ?, ?, 1)
      `).run(input.name, input.fileHash ?? null, input.type ?? null, `cloud:${randomUUID()}`,
        `managed:${input.versionId}`, commandsJson, input.packageId, input.versionId, input.nextVersionChoice);
      revision = 1;
    }
    db.prepare(`
      INSERT INTO cloud_skill_versions (
        version_id, skill_name, package_id, version, file_hash, root_path, declarations, commands
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(input.versionId, input.name, input.packageId, input.version ?? null, input.fileHash ?? null,
      input.rootPath, declarationsJson, commandsJson);
    if (input.restoring) restoreCloudSkillPreferences(input.name, input.restoreAgentId, input.declarations);
    return { revision };
  });
  return run.immediate();
}

export function setManagedVersionChoice(
  skillName: string,
  versionChoice: string | null,
  expectedRevision?: number,
): number | null {
  const db = getDb();
  const run = db.transaction(() => {
    const current = getCloudSkill(skillName);
    if (!isManagedCloudSkill(current) || !current.activeVersionId) return null;
    if (expectedRevision !== undefined && current.revision !== expectedRevision) return null;
    flushObservedLegacyDeclarations(db);
    const updated = db.prepare(`
      UPDATE cloud_skills
      SET version_choice = ?, revision = revision + 1, updated_at = datetime('now')
      WHERE skill_name = ? AND package_id = ? AND revision = ?
    `).run(versionChoice, skillName, current.packageId, current.revision);
    return updated.changes === 1 ? current.revision + 1 : null;
  });
  return run.immediate();
}

/** Revoke the active managed version and record uninstall intent; keep files/versions and preferences. */
export function uninstallManagedSkill(
  skillName: string,
  expected?: { activeVersionId?: string; revision?: number },
): boolean {
  const db = getDb();
  const run = db.transaction(() => {
    const current = getCloudSkill(skillName);
    if (!isManagedCloudSkill(current) || !current.activeVersionId) return false;
    if (expected?.activeVersionId !== undefined && current.activeVersionId !== expected.activeVersionId) {
      return false;
    }
    if (expected?.revision !== undefined && current.revision !== expected.revision) {
      return false;
    }
    // Every committed skill write transaction persists read-only legacy observations.
    flushObservedLegacyDeclarations(db);
    const updated = db.prepare(`
      UPDATE cloud_skills
      SET active_version_id = NULL, revision = revision + 1, updated_at = datetime('now')
      WHERE skill_name = ? AND package_id = ? AND active_version_id = ? AND revision = ?
    `).run(skillName, current.packageId, current.activeVersionId, current.revision);
    if (updated.changes !== 1) return false;
    db.prepare(`
      INSERT OR REPLACE INTO cloud_skill_uninstalls (skill_name, legacy_package, target_id)
      VALUES (?, 0, NULL)
    `).run(skillName);
    return true;
  });
  return run.immediate();
}
