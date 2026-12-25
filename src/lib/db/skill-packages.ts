import { getDb } from './connection';
import { getCloudSkill, type CloudSkillRecord } from './cloud-skills';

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
  if (!record?.packageId || !record.activeVersionId) return null;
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

/** Revoke the active managed version and record uninstall intent; keep files/versions and preferences. */
export function uninstallManagedSkill(skillName: string): boolean {
  const db = getDb();
  const current = getCloudSkill(skillName);
  if (!current?.packageId || !current.activeVersionId) return false;
  const updated = db.prepare(`
    UPDATE cloud_skills
    SET active_version_id = NULL, revision = revision + 1, updated_at = datetime('now')
    WHERE skill_name = ? AND package_id = ? AND active_version_id = ?
  `).run(skillName, current.packageId, current.activeVersionId);
  if (updated.changes !== 1) return false;
  db.prepare(`
    INSERT OR REPLACE INTO cloud_skill_uninstalls (skill_name, legacy_package, target_id)
    VALUES (?, 0, NULL)
  `).run(skillName);
  return true;
}
