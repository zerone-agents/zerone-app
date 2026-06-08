import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const messagesRoleCheck: MigrationStep = {
  name: 'messages-role-check',
  migrate(db: Database.Database) {
    const msgColumns = db.prepare("PRAGMA table_info(messages)").all() as { name: string }[];
    const msgColNames = msgColumns.map(c => c.name);

    const msgTableInfo = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='messages'").get() as { sql: string } | undefined;
    if (msgTableInfo?.sql && !msgTableInfo.sql.includes("'error'")) {
      try {
        db.exec(`
          CREATE TABLE messages_new (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'error')),
            content TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            token_usage TEXT,
            sdk_checkpoint_uuid TEXT,
            sdk_session_id TEXT,
            hidden INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
          );
        `);
        const insertCols = msgColNames.join(', ');
        db.prepare(`INSERT INTO messages_new (${insertCols}) SELECT ${insertCols} FROM messages`).run();
        db.exec(`
          DROP TABLE messages;
          ALTER TABLE messages_new RENAME TO messages;
        `);
        console.log('[db] Migrated messages table: role CHECK now includes error');
      } catch (err) {
        console.error('[db] Failed to migrate messages table for error role:', err);
        try { db.exec('DROP TABLE IF EXISTS messages_new'); } catch { /* cleanup */ }
      }
    }
  },
};
