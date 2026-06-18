import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const messagesColumns: MigrationStep = {
  name: 'messages-columns',
  migrate(db: Database.Database) {
    const msgColumns = db.prepare("PRAGMA table_info(messages)").all() as { name: string }[];
    const msgColNames = msgColumns.map(c => c.name);

    if (!msgColNames.includes('sdk_checkpoint_uuid')) {
      db.exec("ALTER TABLE messages ADD COLUMN sdk_checkpoint_uuid TEXT");
    }
    if (!msgColNames.includes('sdk_session_id')) {
      db.exec("ALTER TABLE messages ADD COLUMN sdk_session_id TEXT");
    }
    if (!msgColNames.includes('hidden')) {
      db.exec("ALTER TABLE messages ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0");
    }
    if (!msgColNames.includes('token_usage')) {
      db.exec("ALTER TABLE messages ADD COLUMN token_usage TEXT");
    }
    if (!msgColNames.includes('feedback')) {
      db.exec("ALTER TABLE messages ADD COLUMN feedback TEXT");
    }
    if (!msgColNames.includes('sdk_message_id')) {
      db.exec("ALTER TABLE messages ADD COLUMN sdk_message_id TEXT");
    }
  },
};
