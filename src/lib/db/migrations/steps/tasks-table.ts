import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const tasksTable: MigrationStep = {
  name: 'tasks-table',
  migrate(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'in_progress', 'completed', 'failed')),
        description TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_session_id ON tasks(session_id);
    `);

    const taskColumns = db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[];
    const taskColNames = taskColumns.map(c => c.name);
    if (!taskColNames.includes('source')) {
      db.exec("ALTER TABLE tasks ADD COLUMN source TEXT NOT NULL DEFAULT 'user'");
    }
    if (!taskColNames.includes('sort_order')) {
      db.exec("ALTER TABLE tasks ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
    }
  },
};
