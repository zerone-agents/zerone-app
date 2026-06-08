import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const agentSkillsColumns: MigrationStep = {
  name: 'agent-skills-columns',
  migrate(db: Database.Database) {
    {
      const cols = db.prepare("PRAGMA table_info(agent_skills)").all() as { name: string }[];
      const colNames = cols.map(c => c.name);
      if (!colNames.includes('enabled')) {
        db.exec("ALTER TABLE agent_skills ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1");
      }
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_configs (
        agent_id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);
  },
};
