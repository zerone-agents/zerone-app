import Database from 'better-sqlite3';
import { extractCleanText } from './utils';
import { steps } from './migrations/steps';
import { MigrationError } from './migrations/types';
import { setSchemaVersion, CANONICAL_SCHEMA_VERSION } from './schema-version';

function initDb(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migration_lock (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      locked INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO _migration_lock (id, locked) VALUES (1, 0);
  `);

  const acquired = db.prepare("UPDATE _migration_lock SET locked = 1 WHERE id = 1 AND locked = 0").run();
  if (acquired.changes === 0) {
    return;
  }

  try {
    runMigrations(db);
    ensureFtsIntegrity(db);
    setSchemaVersion(db, CANONICAL_SCHEMA_VERSION);
  } finally {
    db.prepare("UPDATE _migration_lock SET locked = 0 WHERE id = 1").run();
  }
}

export { initDb };

function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT 'New Chat',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      model TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      working_directory TEXT NOT NULL DEFAULT '',
      sdk_session_id TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'error')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'in_progress', 'completed', 'cancelled')),
      description TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS api_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      protocol TEXT NOT NULL DEFAULT '',
      base_url TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      headers_json TEXT NOT NULL DEFAULT '{}',
      role_models_json TEXT NOT NULL DEFAULT '{}',
      options_json TEXT NOT NULL DEFAULT '{}',
      is_builtin INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS media_generations (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'image',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'processing', 'completed', 'failed')),
      provider TEXT NOT NULL DEFAULT 'gemini',
      model TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL DEFAULT '',
      aspect_ratio TEXT NOT NULL DEFAULT '1:1',
      image_size TEXT NOT NULL DEFAULT '1K',
      local_path TEXT NOT NULL DEFAULT '',
      thumbnail_path TEXT NOT NULL DEFAULT '',
      session_id TEXT,
      message_id TEXT,
      tags TEXT NOT NULL DEFAULT '[]',
      metadata TEXT NOT NULL DEFAULT '{}',
      favorited INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS media_tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      color TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS media_jobs (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      status TEXT NOT NULL DEFAULT 'draft'
        CHECK(status IN ('draft','planning','planned','running','paused','completed','cancelled','failed')),
      doc_paths TEXT NOT NULL DEFAULT '[]',
      style_prompt TEXT NOT NULL DEFAULT '',
      batch_config TEXT NOT NULL DEFAULT '{}',
      total_items INTEGER NOT NULL DEFAULT 0,
      completed_items INTEGER NOT NULL DEFAULT 0,
      failed_items INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS media_job_items (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      idx INTEGER NOT NULL DEFAULT 0,
      prompt TEXT NOT NULL DEFAULT '',
      aspect_ratio TEXT NOT NULL DEFAULT '1:1',
      image_size TEXT NOT NULL DEFAULT '1K',
      model TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      source_refs TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','processing','completed','failed','cancelled')),
      retry_count INTEGER NOT NULL DEFAULT 0,
      result_media_generation_id TEXT,
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (job_id) REFERENCES media_jobs(id) ON DELETE CASCADE,
      FOREIGN KEY (result_media_generation_id) REFERENCES media_generations(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS media_context_events (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      job_id TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      sync_mode TEXT NOT NULL DEFAULT 'manual'
        CHECK(sync_mode IN ('manual','auto_batch')),
      synced_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE,
      FOREIGN KEY (job_id) REFERENCES media_jobs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_messages_session_id ON messages(session_id);
    CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_updated_at ON chat_sessions(updated_at);
    CREATE INDEX IF NOT EXISTS idx_tasks_session_id ON tasks(session_id);
    CREATE INDEX IF NOT EXISTS idx_media_created_at ON media_generations(created_at);
    CREATE INDEX IF NOT EXISTS idx_media_session_id ON media_generations(session_id);
    CREATE INDEX IF NOT EXISTS idx_media_status ON media_generations(status);
    CREATE INDEX IF NOT EXISTS idx_media_jobs_session_id ON media_jobs(session_id);
    CREATE INDEX IF NOT EXISTS idx_media_jobs_status ON media_jobs(status);
    CREATE INDEX IF NOT EXISTS idx_media_job_items_job_id ON media_job_items(job_id);
    CREATE INDEX IF NOT EXISTS idx_media_job_items_status ON media_job_items(status);
    CREATE INDEX IF NOT EXISTS idx_media_context_events_job_id ON media_context_events(job_id);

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

    CREATE TABLE IF NOT EXISTS cron_executions (
      id TEXT PRIMARY KEY,
      cron_task_id TEXT NOT NULL,
      session_id TEXT,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running'
        CHECK(status IN ('pending','running','succeeded','failed','timeout','cancelled','orphaned','completed','stopped')),
      output TEXT,
      error TEXT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      scheduled_fire_time INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_cron_exec_task ON cron_executions(cron_task_id);
    CREATE INDEX IF NOT EXISTS idx_cron_exec_started ON cron_executions(started_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cron_exec_dedup ON cron_executions(cron_task_id, scheduled_fire_time);

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      email TEXT,
      display_name TEXT,
      tenant_id TEXT,
      org_id TEXT,
      roles_json TEXT DEFAULT '[]',
      permissions_json TEXT DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS input_drafts (
      session_id TEXT PRIMARY KEY,
      draft_text TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS agent_skills (
      agent_id TEXT NOT NULL,
      skill_name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (agent_id, skill_name)
    );

    CREATE TABLE IF NOT EXISTS agent_states (
      agent_id TEXT PRIMARY KEY,
      is_active INTEGER NOT NULL DEFAULT 0,
      activated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS agent_configs (
      agent_id TEXT PRIMARY KEY,
      config_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS message_texts USING fts5(
      message_id UNINDEXED,
      clean_text,
      session_id UNINDEXED,
      role UNINDEXED,
      created_at UNINDEXED,
      tokenize='unicode61'
    );
  `);

  ensureCronExecutionsMigration(db);

  migrateDb(db);
}

function ensureFtsIntegrity(db: Database.Database): void {
  const msgCount = (db.prepare('SELECT COUNT(*) AS cnt FROM messages').get() as { cnt: number }).cnt;
  const ftsCount = (db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt;
  const nullContentCount = (db.prepare("SELECT COUNT(*) AS cnt FROM message_texts WHERE clean_text IS NULL").get() as { cnt: number }).cnt;
  if (msgCount === ftsCount && nullContentCount === 0) return;

  console.log(`[db] FTS integrity: messages=${msgCount}, message_texts=${ftsCount}, null_content=${nullContentCount} — rebuilding (DROP+CREATE)...`);

  const rows = db.prepare('SELECT id, session_id, role, content, created_at FROM messages ORDER BY created_at ASC').all() as { id: string; session_id: string; role: string; content: string; created_at: string }[];

  db.exec('DROP TABLE IF EXISTS message_texts');
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS message_texts USING fts5(
    message_id UNINDEXED,
    clean_text,
    session_id UNINDEXED,
    role UNINDEXED,
    created_at UNINDEXED,
    tokenize='unicode61'
  )`);

  const backfill = db.transaction(() => {
    const stmt = db.prepare(
      'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
    );
    for (const row of rows) {
      const cleanText = extractCleanText(row.content);
      if (!cleanText) continue;
      stmt.run(row.id, cleanText, row.session_id, row.role, row.created_at);
    }
  });
  backfill();
  console.log(`[db] FTS backfill complete: ${rows.length} rows processed`);
}

function migrateDb(db: Database.Database): void {
  for (const step of steps) {
    try {
      step.migrate(db);
    } catch (err) {
      throw new MigrationError(step.name, err);
    }
  }
}

export function ensureCronExecutionsMigration(db: Database.Database): void {
  const row = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cron_executions'"
  ).get() as { sql: string } | undefined;

  if (!row?.sql) {
    return;
  }
  if (row.sql.includes("'pending'")) {
    return;
  }

  try {
    db.exec('ALTER TABLE cron_executions ADD COLUMN scheduled_fire_time INTEGER');
  } catch { }

  db.exec(`
    ALTER TABLE cron_executions RENAME TO cron_executions_legacy;

    CREATE TABLE cron_executions (
      id TEXT PRIMARY KEY,
      cron_task_id TEXT NOT NULL,
      session_id TEXT,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running'
        CHECK(status IN ('pending','running','succeeded','failed','timeout','cancelled','orphaned','completed','stopped')),
      output TEXT,
      error TEXT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      scheduled_fire_time INTEGER
    );

    INSERT INTO cron_executions (
      id, cron_task_id, session_id, prompt, status, output, error, started_at, completed_at, scheduled_fire_time
    )
    SELECT
      id, cron_task_id, session_id, prompt,
      CASE
        WHEN status = 'completed' THEN 'succeeded'
        WHEN status = 'stopped' THEN 'cancelled'
        ELSE status
      END,
      NULLIF(output, ''),
      error,
      started_at,
      completed_at,
      COALESCE(scheduled_fire_time, CAST(strftime('%s', started_at) || '000' AS INTEGER))
    FROM cron_executions_legacy;

    DROP TABLE cron_executions_legacy;

    CREATE INDEX IF NOT EXISTS idx_cron_exec_task ON cron_executions(cron_task_id);
    CREATE INDEX IF NOT EXISTS idx_cron_exec_started ON cron_executions(started_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cron_exec_dedup
      ON cron_executions(cron_task_id, scheduled_fire_time);
  `);

  console.log('[db] cron_executions migration complete');

  db.exec(`
    CREATE TABLE IF NOT EXISTS cloud_skills (
      skill_name TEXT PRIMARY KEY,
      file_hash TEXT,
      installed_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT
    );
  `);

  console.log('[db] cloud_skills table ensured');
}
