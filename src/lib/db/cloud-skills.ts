import { getDb } from './connection';

export interface CloudSkillRecord {
  skillName: string;
  fileHash: string | null;
  installedAt: string;
  updatedAt: string | null;
}

export function upsertCloudSkill(skillName: string, fileHash: string | null): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO cloud_skills (skill_name, file_hash, installed_at, updated_at)
    VALUES (?, ?, datetime('now'), datetime('now'))
    ON CONFLICT(skill_name) DO UPDATE SET
      file_hash = excluded.file_hash,
      updated_at = datetime('now')
  `).run(skillName, fileHash);
}

export function getCloudSkill(skillName: string): CloudSkillRecord | null {
  const db = getDb();
  const row = db.prepare('SELECT skill_name, file_hash, installed_at, updated_at FROM cloud_skills WHERE skill_name = ?').get(skillName) as { skill_name: string; file_hash: string | null; installed_at: string; updated_at: string | null } | undefined;
  if (!row) return null;
  return {
    skillName: row.skill_name,
    fileHash: row.file_hash,
    installedAt: row.installed_at,
    updatedAt: row.updated_at,
  };
}

export function getAllCloudSkills(): CloudSkillRecord[] {
  const db = getDb();
  const rows = db.prepare('SELECT skill_name, file_hash, installed_at, updated_at FROM cloud_skills').all() as Array<{ skill_name: string; file_hash: string | null; installed_at: string; updated_at: string | null }>;
  return rows.map((r) => ({
    skillName: r.skill_name,
    fileHash: r.file_hash,
    installedAt: r.installed_at,
    updatedAt: r.updated_at,
  }));
}

export function removeCloudSkill(skillName: string): void {
  const db = getDb();
  db.prepare('DELETE FROM cloud_skills WHERE skill_name = ?').run(skillName);
}
