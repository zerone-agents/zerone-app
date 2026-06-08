import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const bridgeTables: MigrationStep = {
  name: 'bridge-tables',
  migrate(db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS channel_bindings (
        id TEXT PRIMARY KEY,
        channel_type TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        yione_session_id TEXT NOT NULL,
        sdk_session_id TEXT NOT NULL DEFAULT '',
        working_directory TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'code' CHECK(mode IN ('code', 'plan', 'ask')),
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (yione_session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE,
        UNIQUE(channel_type, chat_id)
      );
      CREATE INDEX IF NOT EXISTS idx_channel_bindings_session ON channel_bindings(yione_session_id);
      CREATE INDEX IF NOT EXISTS idx_channel_bindings_lookup ON channel_bindings(channel_type, chat_id);

      CREATE TABLE IF NOT EXISTS channel_offsets (
        channel_type TEXT PRIMARY KEY,
        offset_value TEXT NOT NULL DEFAULT '0',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS channel_dedupe (
        dedup_key TEXT PRIMARY KEY,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_channel_dedupe_expires ON channel_dedupe(expires_at);

      CREATE TABLE IF NOT EXISTS channel_outbound_refs (
        id TEXT PRIMARY KEY,
        channel_type TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        yione_session_id TEXT NOT NULL,
        platform_message_id TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'response',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_outbound_refs_session ON channel_outbound_refs(yione_session_id);

      CREATE TABLE IF NOT EXISTS channel_audit_logs (
        id TEXT PRIMARY KEY,
        channel_type TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        direction TEXT NOT NULL CHECK(direction IN ('inbound', 'outbound')),
        message_id TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_audit_logs_chat ON channel_audit_logs(channel_type, chat_id);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON channel_audit_logs(created_at);

      CREATE TABLE IF NOT EXISTS channel_permission_links (
        id TEXT PRIMARY KEY,
        permission_request_id TEXT NOT NULL,
        channel_type TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        tool_name TEXT NOT NULL DEFAULT '',
        suggestions TEXT NOT NULL DEFAULT '',
        resolved INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_perm_links_request ON channel_permission_links(permission_request_id);
    `);

    const permLinkCols = db.prepare("PRAGMA table_info(channel_permission_links)").all() as { name: string }[];
    const permLinkColNames = permLinkCols.map(c => c.name);
    if (permLinkColNames.length > 0 && !permLinkColNames.includes('tool_name')) {
      db.exec("ALTER TABLE channel_permission_links ADD COLUMN tool_name TEXT NOT NULL DEFAULT ''");
    }
    if (permLinkColNames.length > 0 && !permLinkColNames.includes('suggestions')) {
      db.exec("ALTER TABLE channel_permission_links ADD COLUMN suggestions TEXT NOT NULL DEFAULT ''");
    }
    if (permLinkColNames.length > 0 && !permLinkColNames.includes('resolved')) {
      db.exec("ALTER TABLE channel_permission_links ADD COLUMN resolved INTEGER NOT NULL DEFAULT 0");
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS channel_configs (
        id TEXT PRIMARY KEY,
        channel_type TEXT NOT NULL,
        account_id TEXT NOT NULL DEFAULT 'default',
        config_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(channel_type, account_id)
      );
    `);
  },
};
