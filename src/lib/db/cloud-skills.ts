import fs from 'fs';
import os from 'os';
import path from 'path';
import { getDb } from './connection';

function ensureTable(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS cloud_skills (
      skill_name TEXT PRIMARY KEY,
      file_hash TEXT,
      type TEXT,
      installed_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT
    );
  `);

  const cols = db.prepare("PRAGMA table_info(cloud_skills)").all() as { name: string }[];
  if (!cols.some((c) => c.name === 'type')) {
    db.exec('ALTER TABLE cloud_skills ADD COLUMN type TEXT');
  }
}

export interface CloudSkillRecord {
  skillName: string;
  fileHash: string | null;
  type: string | null;
  installedAt: string;
  updatedAt: string | null;
}

export function upsertCloudSkill(skillName: string, fileHash: string | null, type?: string | null): void {
  ensureTable();
  const db = getDb();
  db.prepare(`
    INSERT INTO cloud_skills (skill_name, file_hash, type, installed_at, updated_at)
    VALUES (?, ?, ?, datetime('now'), datetime('now'))
    ON CONFLICT(skill_name) DO UPDATE SET
      file_hash = excluded.file_hash,
      type = COALESCE(excluded.type, cloud_skills.type),
      updated_at = datetime('now')
  `).run(skillName, fileHash, type ?? null);
}

export function syncCloudSkillTypes(skills: Array<{ name: string; type: string }>): void {
  ensureTable();
  const db = getDb();
  const stmt = db.prepare(`
    UPDATE cloud_skills SET type = ?, updated_at = datetime('now')
    WHERE skill_name = ?
  `);
  for (const s of skills) {
    stmt.run(s.type, s.name);
  }
}

export function getCloudSkill(skillName: string): CloudSkillRecord | null {
  ensureTable();
  const db = getDb();
  const row = db.prepare('SELECT skill_name, file_hash, type, installed_at, updated_at FROM cloud_skills WHERE skill_name = ?').get(skillName) as { skill_name: string; file_hash: string | null; type: string | null; installed_at: string; updated_at: string | null } | undefined;
  if (!row) return null;
  return {
    skillName: row.skill_name,
    fileHash: row.file_hash,
    type: row.type,
    installedAt: row.installed_at,
    updatedAt: row.updated_at,
  };
}

export function getAllCloudSkills(): CloudSkillRecord[] {
  ensureTable();
  const db = getDb();
  const rows = db.prepare('SELECT skill_name, file_hash, type, installed_at, updated_at FROM cloud_skills').all() as Array<{ skill_name: string; file_hash: string | null; type: string | null; installed_at: string; updated_at: string | null }>;
  return rows.map((r) => ({
    skillName: r.skill_name,
    fileHash: r.file_hash,
    type: r.type,
    installedAt: r.installed_at,
    updatedAt: r.updated_at,
  }));
}

export function removeCloudSkill(skillName: string): void {
  ensureTable();
  const db = getDb();
  db.prepare('DELETE FROM cloud_skills WHERE skill_name = ?').run(skillName);
}

export function cleanupStaleCloudSkills(): void {
  ensureTable();
  const db = getDb();
  const rows = db.prepare('SELECT skill_name, file_hash FROM cloud_skills').all() as { skill_name: string; file_hash: string | null }[];
  const skillsDir = path.join(os.homedir(), '.yione', 'skills');
  const delStmt = db.prepare('DELETE FROM cloud_skills WHERE skill_name = ?');
  for (const row of rows) {
    if (!row.file_hash) {
      const skillMd = path.join(skillsDir, row.skill_name, 'SKILL.md');
      if (!fs.existsSync(skillMd)) {
        delStmt.run(row.skill_name);
      }
    }
  }
}
