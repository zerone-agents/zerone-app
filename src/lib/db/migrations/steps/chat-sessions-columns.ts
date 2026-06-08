import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const chatSessionsColumns: MigrationStep = {
  name: 'chat-sessions-columns',
  migrate(db: Database.Database) {
    const columns = db.prepare("PRAGMA table_info(chat_sessions)").all() as { name: string }[];
    const colNames = columns.map(c => c.name);

    if (!colNames.includes('model')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN model TEXT NOT NULL DEFAULT ''");
    }
    if (!colNames.includes('system_prompt')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN system_prompt TEXT NOT NULL DEFAULT ''");
    }
    if (!colNames.includes('sdk_session_id')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN sdk_session_id TEXT NOT NULL DEFAULT ''");
    }
    if (!colNames.includes('project_name')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN project_name TEXT NOT NULL DEFAULT ''");
      db.exec(`
        UPDATE chat_sessions
        SET project_name = CASE
          WHEN working_directory != '' THEN REPLACE(REPLACE(working_directory, RTRIM(working_directory, REPLACE(working_directory, '/', '')), ''), '/', '')
          ELSE ''
        END
        WHERE project_name = ''
      `);
    }
    if (!colNames.includes('status')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
    }
    if (!colNames.includes('mode')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'code'");
    }
    if (!colNames.includes('provider_name')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN provider_name TEXT NOT NULL DEFAULT ''");
    }
    if (!colNames.includes('provider_id')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN provider_id TEXT NOT NULL DEFAULT ''");
    }
    if (!colNames.includes('sdk_cwd')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN sdk_cwd TEXT NOT NULL DEFAULT ''");
      db.exec("UPDATE chat_sessions SET sdk_cwd = working_directory WHERE sdk_cwd = '' AND working_directory != ''");
    }
    if (!colNames.includes('runtime_status')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN runtime_status TEXT NOT NULL DEFAULT 'idle'");
    }
    if (!colNames.includes('runtime_updated_at')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN runtime_updated_at TEXT NOT NULL DEFAULT ''");
    }
    if (!colNames.includes('runtime_error')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN runtime_error TEXT NOT NULL DEFAULT ''");
    }
    if (!colNames.includes('permission_profile')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN permission_profile TEXT NOT NULL DEFAULT 'default'");
    }
    if (!colNames.includes('agent_id')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN agent_id TEXT NOT NULL DEFAULT ''");
    }
    if (!colNames.includes('hidden')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0");
    }
    if (!colNames.includes('extra_directories')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN extra_directories TEXT NOT NULL DEFAULT '[]'");
    }
    if (!colNames.includes('workspace_directory')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN workspace_directory TEXT NOT NULL DEFAULT ''");
    }
    if (!colNames.includes('is_user_bound')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN is_user_bound INTEGER NOT NULL DEFAULT 0");
    }
    if (!colNames.includes('pinned')) {
      db.exec("ALTER TABLE chat_sessions ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
    }

    db.exec("CREATE INDEX IF NOT EXISTS idx_sessions_runtime_status ON chat_sessions(runtime_status)");
  },
};
