import { randomUUID } from 'node:crypto';
import { getDb } from './connection';

function ensureTable(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS cloud_skills (
      skill_name TEXT PRIMARY KEY,
      setting_key TEXT,
      file_hash TEXT,
      type TEXT,
      installed_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT
    );
  `);
}

export interface CloudSkillRecord {
  skillName: string;
  settingKey: string;
  fileHash: string | null;
  type: string | null;
  installedAt: string;
  updatedAt: string | null;
}

export function upsertCloudSkill(skillName: string, fileHash: string | null, type?: string | null): void {
  ensureTable();
  const db = getDb();
  // A pre-existing key can belong to a local skill even if its file is
  // currently missing. Updates keep the package's original key.
  db.prepare(`
    INSERT INTO cloud_skills (skill_name, file_hash, type, setting_key, installed_at, updated_at)
    VALUES (?, ?, ?, CASE WHEN EXISTS (
      SELECT 1 FROM agent_skills WHERE skill_name = ?
    ) THEN ? END, datetime('now'), datetime('now'))
    ON CONFLICT(skill_name) DO UPDATE SET
      file_hash = COALESCE(excluded.file_hash, cloud_skills.file_hash),
      type = COALESCE(excluded.type, cloud_skills.type),
      updated_at = datetime('now')
  `).run(skillName, fileHash, type ?? null, skillName, `cloud:${randomUUID()}`);
}

const selectCloudSkills = `
  SELECT skill_name AS skillName, COALESCE(setting_key, skill_name) AS settingKey,
         file_hash AS fileHash, type, installed_at AS installedAt, updated_at AS updatedAt
  FROM cloud_skills
`;

export function getCloudSkill(skillName: string): CloudSkillRecord | null {
  ensureTable();
  const row = getDb().prepare(`${selectCloudSkills} WHERE skill_name = ?`).get(skillName);
  return (row as CloudSkillRecord | undefined) ?? null;
}

export function getAllCloudSkills(): CloudSkillRecord[] {
  ensureTable();
  return getDb().prepare(selectCloudSkills).all() as CloudSkillRecord[];
}

export function removeCloudSkill(skillName: string): void {
  ensureTable();
  const db = getDb();
  db.prepare('DELETE FROM cloud_skills WHERE skill_name = ?').run(skillName);
}

// Keep the split even if the local file later disappears. Its old bare-name
// setting must never become a grant for the package.
export function separateCloudSkillSetting(name: string): string {
  const db = getDb();
  return db.transaction(() => {
    const current = getCloudSkill(name);
    if (!current) throw new Error('Cloud skill no longer installed');
    if (current.settingKey !== name) return current.settingKey;
    const key = `cloud:${randomUUID()}`;
    db.prepare('UPDATE cloud_skills SET setting_key = ? WHERE skill_name = ?').run(key, name);
    // Old installations have no source information. Preserve a possible
    // explicit disable, but never copy an ambiguous grant to an expert.
    db.prepare(`
      INSERT INTO agent_skills (agent_id, skill_name, enabled)
      SELECT agent_id, ?, 0 FROM agent_skills WHERE skill_name = ? AND enabled = 0
    `).run(key, name);
    return key;
  }).immediate();
}
