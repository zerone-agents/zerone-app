import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const wechatTables: MigrationStep = {
  name: 'wechat-tables',
  migrate(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS weixin_accounts (
        account_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL DEFAULT '',
        base_url TEXT NOT NULL DEFAULT '',
        cdn_base_url TEXT NOT NULL DEFAULT '',
        token TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_login_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    db.exec(`
      CREATE TABLE IF NOT EXISTS weixin_context_tokens (
        account_id TEXT NOT NULL,
        peer_user_id TEXT NOT NULL,
        context_token TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY(account_id, peer_user_id)
      );
    `);
  },
};
