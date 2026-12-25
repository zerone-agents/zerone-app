import { getDb } from './connection';

export interface LegacySkillImportRecord {
  targetId: string;
  skillName: string;
  originalPath: string;
  contentFingerprint: string;
  packageId: string;
  versionId: string;
  importedAt: string;
}

const selectImports = `
  SELECT target_id AS targetId, skill_name AS skillName, original_path AS originalPath,
         content_fingerprint AS contentFingerprint, package_id AS packageId,
         version_id AS versionId, imported_at AS importedAt
  FROM legacy_skill_imports
`;

export function readLegacySkillImports(): LegacySkillImportRecord[] {
  return getDb().prepare(`${selectImports} ORDER BY imported_at ASC, target_id ASC`)
    .all() as LegacySkillImportRecord[];
}

export function getLegacySkillImportByTargetId(targetId: string): LegacySkillImportRecord | null {
  const row = getDb().prepare(`${selectImports} WHERE target_id = ?`).get(targetId);
  return (row as LegacySkillImportRecord | undefined) ?? null;
}

export function upsertLegacySkillImport(record: Omit<LegacySkillImportRecord, 'importedAt'>): void {
  getDb().prepare(`
    INSERT INTO legacy_skill_imports (
      target_id, skill_name, original_path, content_fingerprint, package_id, version_id
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(target_id) DO UPDATE SET
      skill_name = excluded.skill_name,
      original_path = excluded.original_path,
      content_fingerprint = excluded.content_fingerprint,
      package_id = excluded.package_id,
      version_id = excluded.version_id,
      imported_at = datetime('now')
  `).run(record.targetId, record.skillName, record.originalPath, record.contentFingerprint,
    record.packageId, record.versionId);
}
