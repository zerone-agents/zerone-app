import Database from 'better-sqlite3';
import path from 'path';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import type { ChatSession, Message, SettingsMap, TaskItem, TaskStatus, ApiProvider, CreateProviderRequest, UpdateProviderRequest, MediaJob, MediaJobStatus, MediaJobItem, MediaJobItemStatus, MediaContextEvent, BatchConfig, CronExecution, TokenUsage } from '@/types';

/**
 * Slugify a string for use in IDs.
 */
function slugify(text: string): string {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')     // Replace spaces with -
    .replace(/[^\w-]+/g, '')  // Remove all non-word chars
    .replace(/--+/g, '-');    // Replace multiple - with single -
}

/**
 * Generate a readable provider ID.
 */
function generateProviderId(data: CreateProviderRequest): string {
  // 1. Builtin providers use their preset_key directly
  if (data.is_builtin && data.preset_key) {
    return data.preset_key;
  }

  // 2. Custom providers from preset use preset_key + suffix
  if (data.preset_key) {
    const suffix = crypto.randomBytes(2).toString('hex');
    return `${data.preset_key}-${suffix}`;
  }

  // 3. Raw custom providers use slugified name + suffix
  const base = slugify(data.name || 'custom');
  const suffix = crypto.randomBytes(2).toString('hex');
  return `${base}-${suffix}`;
}

import type { ChannelType, ChannelBinding } from './bridge/types';
import { VENDOR_PRESETS } from './provider-catalog';

function getDbPath(): string {
  const dataDir = process.env.YIONE_DATA_DIR || path.join(os.homedir(), '.yione');
  return path.join(dataDir, 'yione.db');
}

let db: Database.Database | null = null;
let dbPath: string | null = null;

export function getDb(): Database.Database {
  const currentPath = getDbPath();
  // If path changed or db not initialized, close existing and reopen
  if (db && dbPath !== currentPath) {
    closeDb();
  }
  if (!db) {
    dbPath = currentPath;
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    // Migrate from old locations if the new DB doesn't exist yet
    if (!fs.existsSync(dbPath)) {
      const home = os.homedir();
      const oldPaths = [
        // Old Electron userData paths (app.getPath('userData'))
        path.join(home, 'Library', 'Application Support', 'Yi-One', 'yione.db'),
        path.join(home, 'Library', 'Application Support', 'yione', 'yione.db'),
        path.join(home, 'Library', 'Application Support', 'Claude GUI', 'yione.db'),
        // Old dev-mode fallback
        path.join(process.cwd(), 'data', 'yione.db'),
        // Legacy name
        path.join(home, 'Library', 'Application Support', 'Yi-One', 'claude-gui.db'),
        path.join(home, 'Library', 'Application Support', 'yione', 'claude-gui.db'),
      ];
      for (const oldPath of oldPaths) {
        if (fs.existsSync(oldPath)) {
          try {
            fs.copyFileSync(oldPath, dbPath);
            // Also copy WAL/SHM if they exist
            if (fs.existsSync(oldPath + '-wal')) fs.copyFileSync(oldPath + '-wal', dbPath + '-wal');
            if (fs.existsSync(oldPath + '-shm')) fs.copyFileSync(oldPath + '-shm', dbPath + '-shm');
            console.log(`[db] Migrated database from ${oldPath}`);
            break;
          } catch (err) {
            console.warn(`[db] Failed to migrate from ${oldPath}:`, err);
          }
        }
      }
    }

    db = new Database(dbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    console.log(`[db] Opening database at ${dbPath}`);
    initDb(db);
  }
  return db;
}

function initDb(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migration_lock (
      id INTEGER PRIMARY KEY CHECK (id = 1),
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
  } finally {
    db.prepare("UPDATE _migration_lock SET locked = 0 WHERE id = 1").run();
  }
}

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
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'in_progress', 'completed', 'failed')),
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

    -- Bridge: IM channel bindings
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

    -- Bridge: polling offset watermarks per adapter
    CREATE TABLE IF NOT EXISTS channel_offsets (
      channel_type TEXT PRIMARY KEY,
      offset_value TEXT NOT NULL DEFAULT '0',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Bridge: idempotent message dedup
    CREATE TABLE IF NOT EXISTS channel_dedupe (
      dedup_key TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_channel_dedupe_expires ON channel_dedupe(expires_at);

    -- Bridge: outbound message references (for editing/deleting sent messages)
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

    -- Bridge: audit log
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

    -- Bridge: permission request → IM message links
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

    -- Cron execution history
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

    -- Users table (local cache for authenticated users)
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

    CREATE TABLE IF NOT EXISTS skill_enablement_cache (
      skill_name TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      deleted_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (skill_name, agent_id)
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

    -- FTS5 search index for clean message text (regular table, stores content for SELECT)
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

  // Run migrations for existing databases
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

function syncBuiltinProvider(db: Database.Database): void {
  const builtinPresets = VENDOR_PRESETS.filter(p => p.builtin);
  if (builtinPresets.length === 0) return;

  const dismissed = db.prepare("SELECT value FROM settings WHERE key = 'builtin_provider_dismissed'").get() as { value: string } | undefined;
  if (dismissed?.value) return;

  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  const selectStmt = db.prepare(
    `SELECT * FROM api_providers WHERE preset_key = ? AND is_builtin = 1`
  );
  const insertStmt = db.prepare(
    `INSERT INTO api_providers (id, name, protocol, base_url, api_key, preset_key, sort_order, headers_json, role_models_json, options_json, is_builtin, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const updateStmt = db.prepare(
    `UPDATE api_providers SET name = ?, protocol = ?, base_url = ?, api_key = ?, updated_at = ? WHERE id = ?`
  );

  for (const preset of builtinPresets) {
    const existing = selectStmt.get(preset.key) as ApiProvider | undefined;

    if (!existing) {
      if (preset !== builtinPresets[0]) continue;
      const id = crypto.randomBytes(16).toString('hex');
      insertStmt.run(
        id,
        preset.name,
        preset.protocol,
        preset.baseUrl,
        preset.lockedApiKey || '',
        preset.key,
        0,
        '{}',
        '{}',
        '{}',
        1,
        'Built-in free plan',
        now,
        now,
      );
      continue;
    }

    const needsUpdate =
      existing.name !== preset.name ||
      existing.protocol !== preset.protocol ||
      existing.base_url !== preset.baseUrl ||
      existing.api_key !== (preset.lockedApiKey || '');

    if (needsUpdate) {
      updateStmt.run(
        preset.name,
        preset.protocol,
        preset.baseUrl,
        preset.lockedApiKey || '',
        now,
        existing.id,
      );
    }
  }
}

function migrateDb(db: Database.Database): void {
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
    // Backfill project_name from working_directory for existing rows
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
    // Backfill sdk_cwd from working_directory for existing sessions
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

  // Migrate messages role CHECK constraint to include 'error'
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

  // Ensure tasks table exists for databases created before this migration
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

  // Add source column to tasks table (user vs sdk)
  const taskColumns = db.prepare("PRAGMA table_info(tasks)").all() as { name: string }[];
  const taskColNames = taskColumns.map(c => c.name);
  if (!taskColNames.includes('source')) {
    db.exec("ALTER TABLE tasks ADD COLUMN source TEXT NOT NULL DEFAULT 'user'");
  }
  if (!taskColNames.includes('sort_order')) {
    db.exec("ALTER TABLE tasks ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
  }

  // Ensure api_providers table exists for databases created before this migration
  db.exec(`
    CREATE TABLE IF NOT EXISTS api_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      provider_type TEXT NOT NULL DEFAULT 'anthropic',
      base_url TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      extra_env TEXT NOT NULL DEFAULT '{}',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Add missing provider columns — covers all versions of the table schema.
  // Each check is idempotent: ALTER TABLE is only run when the column is absent.
  {
    const providerCols = db.prepare("PRAGMA table_info(api_providers)").all() as { name: string }[];
    const provColNames = providerCols.map(c => c.name);
    // Core columns that may be missing in very old databases
    if (!provColNames.includes('provider_type')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN provider_type TEXT NOT NULL DEFAULT 'anthropic'");
    }
    if (!provColNames.includes('is_active')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN is_active INTEGER NOT NULL DEFAULT 0");
    }
    if (!provColNames.includes('sort_order')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
    }
    if (!provColNames.includes('extra_env')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN extra_env TEXT NOT NULL DEFAULT '{}'");
    }
    if (!provColNames.includes('notes')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN notes TEXT NOT NULL DEFAULT ''");
    }
    if (!provColNames.includes('created_at')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN created_at TEXT NOT NULL DEFAULT (datetime('now'))");
    }
    if (!provColNames.includes('updated_at')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN updated_at TEXT NOT NULL DEFAULT (datetime('now'))");
    }
    // Newer columns added in subsequent migrations
    if (!provColNames.includes('protocol')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN protocol TEXT NOT NULL DEFAULT ''");
    }
    if (!provColNames.includes('headers_json')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN headers_json TEXT NOT NULL DEFAULT '{}'");
    }
    if (!provColNames.includes('role_models_json')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN role_models_json TEXT NOT NULL DEFAULT '{}'");
    }
    if (!provColNames.includes('options_json')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN options_json TEXT NOT NULL DEFAULT '{}'");
    }
    if (!provColNames.includes('is_builtin')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN is_builtin INTEGER NOT NULL DEFAULT 0");
    }
  }

  // Create provider_models table
  db.exec(`
    CREATE TABLE IF NOT EXISTS provider_models (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      capabilities_json TEXT NOT NULL DEFAULT '{}',
      variants_json TEXT NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (provider_id) REFERENCES api_providers(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_provider_models_provider_id ON provider_models(provider_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_provider_models_provider_model ON provider_models(provider_id, model_id);
  `);

  // Ensure media_generations table exists for databases created before this migration
  db.exec(`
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

    CREATE INDEX IF NOT EXISTS idx_media_created_at ON media_generations(created_at);
    CREATE INDEX IF NOT EXISTS idx_media_session_id ON media_generations(session_id);
    CREATE INDEX IF NOT EXISTS idx_media_status ON media_generations(status);
  `);

  // Ensure media_jobs tables exist for databases created before this migration
  db.exec(`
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

    CREATE INDEX IF NOT EXISTS idx_media_jobs_session_id ON media_jobs(session_id);
    CREATE INDEX IF NOT EXISTS idx_media_jobs_status ON media_jobs(status);
    CREATE INDEX IF NOT EXISTS idx_media_job_items_job_id ON media_job_items(job_id);
    CREATE INDEX IF NOT EXISTS idx_media_job_items_status ON media_job_items(status);
    CREATE INDEX IF NOT EXISTS idx_media_context_events_job_id ON media_context_events(job_id);
  `);

  // Add favorited column to media_generations if missing
  try {
    db.exec("ALTER TABLE media_generations ADD COLUMN favorited INTEGER NOT NULL DEFAULT 0");
  } catch {
    // Column already exists
  }

  // Recover stale jobs: mark 'running' jobs as 'paused' after process restart
  db.exec(`
    UPDATE media_jobs SET status = 'paused', updated_at = datetime('now')
    WHERE status = 'running'
  `);
  db.exec(`
    UPDATE media_job_items SET status = 'pending', updated_at = datetime('now')
    WHERE status = 'processing'
  `);

  // Create session_runtime_locks table
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_runtime_locks (
      session_id TEXT PRIMARY KEY,
      lock_id TEXT NOT NULL,
      owner TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_runtime_locks_expires_at ON session_runtime_locks(expires_at);
  `);

  // Create permission_requests table
  db.exec(`
    CREATE TABLE IF NOT EXISTS permission_requests (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      sdk_session_id TEXT NOT NULL DEFAULT '',
      tool_name TEXT NOT NULL,
      tool_input TEXT NOT NULL,
      decision_reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('pending','allow','deny','timeout','aborted')),
      updated_permissions TEXT NOT NULL DEFAULT '[]',
      updated_input TEXT,
      message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL,
      resolved_at TEXT,
      FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_permission_session_status ON permission_requests(session_id, status);
    CREATE INDEX IF NOT EXISTS idx_permission_expires_at ON permission_requests(expires_at);
  `);

  // Startup recovery: reset stale runtime states from previous process
  db.exec(`
    UPDATE chat_sessions
    SET runtime_status = 'idle',
        runtime_error = 'Process restarted',
        runtime_updated_at = datetime('now')
    WHERE runtime_status IN ('running', 'waiting_permission')
  `);
  db.exec("DELETE FROM session_runtime_locks");
  db.exec(`
    UPDATE permission_requests
    SET status = 'aborted',
        resolved_at = datetime('now'),
        message = 'Process restarted'
    WHERE status = 'pending'
  `);

  // ── v8: Add preset_key column BEFORE using it in migrations below ──
  {
    const cols = db.prepare("PRAGMA table_info(api_providers)").all() as { name: string }[];
    const colNames = cols.map(c => c.name);
    if (!colNames.includes('preset_key')) {
      db.exec("ALTER TABLE api_providers ADD COLUMN preset_key TEXT");
    }
  }

  // Migrate existing settings to a default provider if api_providers is empty
  const providerCount = db.prepare('SELECT COUNT(*) as count FROM api_providers').get() as { count: number };
  if (providerCount.count === 0) {
    const tokenRow = db.prepare("SELECT value FROM settings WHERE key = 'anthropic_auth_token'").get() as { value: string } | undefined;
    const baseUrlRow = db.prepare("SELECT value FROM settings WHERE key = 'anthropic_base_url'").get() as { value: string } | undefined;
    if (tokenRow?.value || baseUrlRow?.value) {
      const id = crypto.randomBytes(16).toString('hex');
      const now = new Date().toISOString().replace('T', ' ').split('.')[0];
      db.prepare(
        'INSERT INTO api_providers (id, name, protocol, base_url, api_key, preset_key, sort_order, headers_json, role_models_json, options_json, is_builtin, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(id, 'Default', 'anthropic', baseUrlRow?.value || '', tokenRow?.value || '', null, 0, '{}', '{}', '{}', 0, 'Migrated from settings', now, now);
    }
    // Sync builtin provider from catalog into database
    syncBuiltinProvider(db);
  }

  // Ensure bridge tables exist for databases created before bridge feature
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

  // Migrate channel_permission_links for databases created before these columns were added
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

  // Channel configs table (structured config for channel plugins)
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

  // WeChat: bot accounts for multi-account support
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

  // WeChat: per-peer context token persistence
  db.exec(`
    CREATE TABLE IF NOT EXISTS weixin_context_tokens (
      account_id TEXT NOT NULL,
      peer_user_id TEXT NOT NULL,
      context_token TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY(account_id, peer_user_id)
    );
  `);

  // ── v7: Remove legacy provider columns ──
  {
    const cols = db.prepare("PRAGMA table_info(api_providers)").all() as { name: string }[];
    const colNames = new Set(cols.map(c => c.name));

    if (colNames.has('is_active')) {
      if (colNames.has('extra_env')) {
        db.prepare('ALTER TABLE api_providers DROP COLUMN extra_env').run();
      }

      if (colNames.has('provider_type')) {
        db.prepare('ALTER TABLE api_providers DROP COLUMN provider_type').run();
      }

      db.prepare('ALTER TABLE api_providers DROP COLUMN is_active').run();
    }

    if (colNames.has('env_overrides_json')) {
      db.prepare('ALTER TABLE api_providers DROP COLUMN env_overrides_json').run();
    }
  }

  // ── v9: Humanize Provider IDs ──
  {
    const providers = db.prepare('SELECT id, name, preset_key, is_builtin FROM api_providers').all() as Array<{ id: string; name: string; preset_key: string | null; is_builtin: number }>;
    for (const p of providers) {
      // Only humanize if it looks like a 32-char hex UUID
      const isUuid = /^[0-9a-f]{32}$/.test(p.id);
      if (!isUuid) continue;

      const newId = generateProviderId({
        name: p.name,
        preset_key: p.preset_key ?? undefined,
        is_builtin: p.is_builtin
      });

      // Avoid collision if newId already exists (unlikely with suffix)
      const exists = db.prepare('SELECT 1 FROM api_providers WHERE id = ?').get(newId);
      if (exists && newId !== p.id) continue;

      db.transaction(() => {
        // Update main table
        db.prepare('UPDATE api_providers SET id = ? WHERE id = ?').run(newId, p.id);
        // Update referencing tables
        db.prepare('UPDATE chat_sessions SET provider_id = ? WHERE provider_id = ?').run(newId, p.id);
        db.prepare('UPDATE provider_models SET provider_id = ? WHERE provider_id = ?').run(newId, p.id);
        // Update settings
        db.prepare("UPDATE settings SET value = ? WHERE key = 'global_default_model_provider' AND value = ?").run(newId, p.id);
        db.prepare("UPDATE settings SET value = ? WHERE key = 'default_provider_id' AND value = ?").run(newId, p.id);
      })();
    }

    // Ensure agent_skills table exists for databases created before this feature
    db.exec(`
    CREATE TABLE IF NOT EXISTS agent_skills (
      agent_id TEXT NOT NULL,
      skill_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (agent_id, skill_name)
    );
  `);

    db.exec(`
    CREATE TABLE IF NOT EXISTS agent_states (
      agent_id TEXT PRIMARY KEY,
      is_active INTEGER NOT NULL DEFAULT 0,
      activated_at TEXT
    );
  `);
  }

  // ── Agent Skills: add enabled column ──
  {
    const cols = db.prepare("PRAGMA table_info(agent_skills)").all() as { name: string }[];
    const colNames = cols.map(c => c.name);
    if (!colNames.includes('enabled')) {
      db.exec("ALTER TABLE agent_skills ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1");
    }
  }

  // ── Skill Enablement Cache: ensure table ──
  {
    db.exec(`
      CREATE TABLE IF NOT EXISTS skill_enablement_cache (
        skill_name TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        enabled INTEGER NOT NULL,
        deleted_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (skill_name, agent_id)
      )
    `);
  }

  // ── Agent Configs: ensure table ──
  {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_configs (
        agent_id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);
  }
}

// ==========================================
// Session Operations
// ==========================================

function parseSession(row: Record<string, unknown>): ChatSession {
  const s = { ...row } as unknown as ChatSession;
  if (typeof s.extra_directories === 'string') {
    try { s.extra_directories = JSON.parse(s.extra_directories); } catch { s.extra_directories = []; }
  } else if (!Array.isArray(s.extra_directories)) {
    s.extra_directories = [];
  }
  // Convert SQLite integer to boolean
  if (typeof s.is_user_bound === 'number') {
    s.is_user_bound = s.is_user_bound === 1;
  }
  if (typeof s.pinned === 'number') {
    s.pinned = s.pinned === 1;
  }
  return s;
}

export function getAllSessions(): ChatSession[] {
  const db = getDb();
  return (db.prepare('SELECT * FROM chat_sessions WHERE hidden = 0 ORDER BY pinned DESC, updated_at DESC').all() as Record<string, unknown>[]).map(parseSession);
}

/**
 * Get sessions that are currently running or waiting for permission.
 */
export function getActiveSessions(): ChatSession[] {
  const db = getDb();
  return (db.prepare(
    "SELECT * FROM chat_sessions WHERE runtime_status IN ('running', 'waiting_permission') ORDER BY runtime_updated_at DESC"
  ).all() as Record<string, unknown>[]).map(parseSession);
}

export function getSession(id: string): ChatSession | undefined {
  const db = getDb();
  const row = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? parseSession(row) : undefined;
}

export function createSession(
  title?: string,
  model?: string,
  appendSystemPrompt?: string,
  workingDirectory?: string,
  mode?: string,
  providerId?: string,
  permissionProfile?: string,
  agentId?: string,
  hidden?: boolean,
): ChatSession {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const wd = workingDirectory || '';
  const projectName = wd ? path.basename(wd) : '';
  const isUserBound = wd ? 1 : 0;

  // Auto-create workspace directory for every session
  const workspaceDir = path.join(os.homedir(), '.yione', 'workspace', id);
  try {
    fs.mkdirSync(workspaceDir, { recursive: true });
  } catch {
    // best effort
  }

  db.prepare(
    'INSERT INTO chat_sessions (id, title, created_at, updated_at, model, system_prompt, working_directory, sdk_session_id, project_name, status, mode, sdk_cwd, provider_id, permission_profile, agent_id, hidden, workspace_directory, is_user_bound) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, title || 'New Chat', now, now, model || '', appendSystemPrompt || '', wd, '', projectName, 'active', mode || 'code', wd, providerId || '', permissionProfile || 'default', agentId || '', hidden ? 1 : 0, workspaceDir, isUserBound);

  return getSession(id)!;
}

export function getLatestSessionByWorkingDirectory(workingDirectory: string): ChatSession | undefined {
  const db = getDb();
  const row = db.prepare(
    'SELECT * FROM chat_sessions WHERE working_directory = ? ORDER BY updated_at DESC LIMIT 1'
  ).get(workingDirectory) as Record<string, unknown> | undefined;
  return row ? parseSession(row) : undefined;
}

export function deleteSession(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(id);
  return result.changes > 0;
}

export function deleteAllSessions(): number {
  const db = getDb();
  const result = db.prepare('DELETE FROM chat_sessions').run();
  return result.changes;
}

export function updateSessionTimestamp(id: string): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?').run(now, id);
}

export function updateSessionTitle(id: string, title: string): void {
  const db = getDb();
  db.prepare('UPDATE chat_sessions SET title = ? WHERE id = ?').run(title, id);
}

export function updateSdkSessionId(id: string, sdkSessionId: string): void {
  const db = getDb();
  db.prepare('UPDATE chat_sessions SET sdk_session_id = ? WHERE id = ?').run(sdkSessionId, id);
}

export function updateSessionModel(id: string, model: string): void {
  const db = getDb();
  db.prepare('UPDATE chat_sessions SET model = ? WHERE id = ?').run(model, id);
}

export function updateSessionProvider(id: string, providerName: string): void {
  const db = getDb();
  db.prepare('UPDATE chat_sessions SET provider_name = ? WHERE id = ?').run(providerName, id);
}

export function updateSessionProviderId(id: string, providerId: string): void {
  const db = getDb();
  db.prepare('UPDATE chat_sessions SET provider_id = ? WHERE id = ?').run(providerId, id);
}

export function getDefaultProviderId(): string | undefined {
  // Primary source: derived from global default model's provider
  const globalProvider = getSetting('global_default_model_provider');
  if (globalProvider) return globalProvider;
  // Legacy fallback: old default_provider_id setting (for migration)
  return getSetting('default_provider_id') || undefined;
}

export function setDefaultProviderId(id: string): void {
  // Write legacy setting
  setSetting('default_provider_id', id);
  // Also write the primary key so getDefaultProviderId() sees the change.
  // Clear global_default_model at the same time — the old model belonged to
  // the previous provider and is no longer valid. The UI will fall back to
  // the provider's first model until the user picks a new default.
  setSetting('global_default_model_provider', id);
  setSetting('global_default_model', '');
}

export function updateSessionWorkingDirectory(id: string, workingDirectory: string): void {
  const db = getDb();
  const projectName = path.basename(workingDirectory);
  // Sync sdk_cwd + clear sdk_session_id — old session context is invalid
  // Set is_user_bound = 1 to indicate user has bound a project directory
  db.prepare('UPDATE chat_sessions SET working_directory = ?, sdk_cwd = ?, project_name = ?, sdk_session_id = ?, is_user_bound = 1 WHERE id = ?').run(workingDirectory, workingDirectory, projectName, '', id);
}

export function updateSessionMode(id: string, mode: string): void {
  const db = getDb();
  db.prepare('UPDATE chat_sessions SET mode = ? WHERE id = ?').run(mode, id);
}

export function updateSessionPermissionProfile(id: string, profile: string): void {
  const db = getDb();
  db.prepare('UPDATE chat_sessions SET permission_profile = ? WHERE id = ?').run(profile, id);
}

export function updateSessionExtraDirectories(id: string, directories: string[]): void {
  const db = getDb();
  db.prepare('UPDATE chat_sessions SET extra_directories = ? WHERE id = ?').run(JSON.stringify(directories), id);
}

export function updateSessionPinned(id: string, pinned: boolean): void {
  const db = getDb();
  db.prepare('UPDATE chat_sessions SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id);
}

// ==========================================
// Message Operations
// ==========================================

export function getMessages(
  sessionId: string,
  options?: { limit?: number; beforeRowId?: number },
): { messages: Message[]; hasMore: boolean } {
  const db = getDb();
  const limit = options?.limit ?? 100;
  const beforeRowId = options?.beforeRowId;

  let rows: Message[];
  if (beforeRowId) {
    // Fetch `limit + 1` rows before the cursor to detect if there are more
    rows = db.prepare(
      'SELECT *, rowid as _rowid FROM messages WHERE session_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT ?'
    ).all(sessionId, beforeRowId, limit + 1) as Message[];
  } else {
    // Fetch the most recent `limit + 1` messages
    rows = db.prepare(
      'SELECT *, rowid as _rowid FROM messages WHERE session_id = ? ORDER BY rowid DESC LIMIT ?'
    ).all(sessionId, limit + 1) as Message[];
  }

  const hasMore = rows.length > limit;
  if (hasMore) {
    rows = rows.slice(0, limit);
  }

  // Reverse to chronological order (ASC)
  rows.reverse();

  for (const row of rows) {
    if (row.token_usage && typeof row.token_usage === 'string') {
      try {
        (row as unknown as Record<string, unknown>).token_usage = JSON.parse(row.token_usage);
      } catch {
        row.token_usage = null;
      }
    }
  }

  return { messages: rows, hasMore };
}

function extractCleanText(content: string): string {
  if (content.startsWith('[')) {
    try {
      const blocks = JSON.parse(content);
      return blocks
        .filter((b: { type: string }) => b.type === 'text')
        .map((b: { text?: string }) => b.text ?? '')
        .join(' ')
        .trim();
    } catch { /* parse failure → fall through to raw content */ }
  }
  return content;
}

export function addMessage(
  sessionId: string,
  role: 'user' | 'assistant' | 'error',
  content: string,
  tokenUsage?: TokenUsage | null,
): Message {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const tokenUsageJson = tokenUsage ? JSON.stringify(tokenUsage) : null;

  const writeMessage = db.transaction(() => {
    db.prepare(
      'INSERT INTO messages (id, session_id, role, content, created_at, token_usage) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, sessionId, role, content, now, tokenUsageJson);

    const cleanText = extractCleanText(content);
    if (cleanText) {
      db.prepare(
        'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(id, cleanText, sessionId, role, now);
    }
  });

  writeMessage();
  updateSessionTimestamp(sessionId);

  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Message;
}

export function addSystemNotice(sessionId: string, content: string): Message {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  db.prepare(
    'INSERT INTO messages (id, session_id, role, content, created_at, hidden) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, sessionId, 'user', content, now, 1);

  updateSessionTimestamp(sessionId);

  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Message;
}

export function updateMessageContent(messageId: string, content: string): number {
  const db = getDb();
  const row = db.prepare('SELECT session_id, role, created_at FROM messages WHERE id = ?').get(messageId) as { session_id: string; role: string; created_at: string } | undefined;
  if (!row) return 0;
  const sync = db.transaction(() => {
    const result = db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, messageId);
    const cleanText = extractCleanText(content);
    db.prepare('DELETE FROM message_texts WHERE message_id = ?').run(messageId);
    if (cleanText) {
      db.prepare(
        'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(messageId, cleanText, row.session_id, row.role, row.created_at);
    }
    return result.changes;
  });
  return sync();
}

export function updateMessageFeedback(messageId: string, feedback: 'positive' | 'negative' | null): number {
  const db = getDb();
  const result = db.prepare('UPDATE messages SET feedback = ? WHERE id = ?').run(feedback, messageId);
  return result.changes;
}

export function updateLatestAssistantMessage(sessionId: string, content: string): number {
  const db = getDb();
  const latest = db.prepare(
    "SELECT id FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at DESC LIMIT 1"
  ).get(sessionId) as { id: string } | undefined;
  if (!latest) return 0;
  const row = db.prepare('SELECT session_id, role, created_at FROM messages WHERE id = ?').get(latest.id) as { session_id: string; role: string; created_at: string };
  const sync = db.transaction(() => {
    const result = db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, latest.id);
    const cleanText = extractCleanText(content);
    db.prepare('DELETE FROM message_texts WHERE message_id = ?').run(latest.id);
    if (cleanText) {
      db.prepare(
        'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(latest.id, cleanText, row.session_id, row.role, row.created_at);
    }
    return result.changes;
  });
  return sync();
}

/**
 * Find the most recent assistant message in a session that contains an image-gen-request,
 * update its content, and return the real message ID. Used as fallback when the frontend
 * only has a temporary message ID.
 *
 * Prefers exact match on rawRequestBlock (the full ```image-gen-request...``` fence).
 * Falls back to prompt hint prefix match if rawRequestBlock is unavailable or doesn't match.
 */
export function updateMessageBySessionAndHint(
  sessionId: string,
  content: string,
  rawRequestBlock?: string,
  promptHint?: string,
): { changes: number; messageId?: string } {
  const db = getDb();

  function syncUpdate(messageId: string): number {
    const row = db.prepare('SELECT session_id, role, created_at FROM messages WHERE id = ?').get(messageId) as { session_id: string; role: string; created_at: string };
    const sync = db.transaction(() => {
      const result = db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, messageId);
      const cleanText = extractCleanText(content);
      db.prepare('DELETE FROM message_texts WHERE message_id = ?').run(messageId);
      if (cleanText) {
        db.prepare(
          'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(messageId, cleanText, row.session_id, row.role, row.created_at);
      }
      return result.changes;
    });
    return sync();
  }

  // Strategy 1: Exact match on the raw ```image-gen-request...``` block content.
  if (rawRequestBlock) {
    const escaped = rawRequestBlock.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
    const row = db.prepare(
      "SELECT id FROM messages WHERE session_id = ? AND role = 'assistant' AND content LIKE ? ESCAPE '\\' AND content NOT LIKE '%image-gen-result%' ORDER BY created_at DESC LIMIT 1"
    ).get(sessionId, `%${escaped}%`) as { id: string } | undefined;
    if (row) {
      return { changes: syncUpdate(row.id), messageId: row.id };
    }
  }

  // Strategy 2: Fallback to prompt hint prefix match (legacy path).
  if (promptHint) {
    const row = db.prepare(
      "SELECT id FROM messages WHERE session_id = ? AND role = 'assistant' AND content LIKE '%image-gen-request%' AND content NOT LIKE '%image-gen-result%' AND content LIKE ? ORDER BY created_at DESC LIMIT 1"
    ).get(sessionId, `%${promptHint.slice(0, 60)}%`) as { id: string } | undefined;
    if (row) {
      return { changes: syncUpdate(row.id), messageId: row.id };
    }
  }

  return { changes: 0 };
}

export function getMessageCountAfter(sessionId: string, keepUpToRowid: number): number {
  const db = getDb();
  const row = db.prepare(
    'SELECT COUNT(*) as cnt FROM messages WHERE session_id = ? AND rowid > ?'
  ).get(sessionId, keepUpToRowid) as { cnt: number };
  return row.cnt;
}

export function clearSessionMessages(sessionId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);
  // Reset SDK session ID so next message starts fresh
  db.prepare('UPDATE chat_sessions SET sdk_session_id = ? WHERE id = ?').run('', sessionId);
}

export function getMessageRowidsBySession(sessionId: string): Array<{ id: string; rowid: number; role: string }> {
  const db = getDb();
  return db.prepare(
    "SELECT id, rowid, role FROM messages WHERE session_id = ? AND role = 'user' ORDER BY rowid ASC"
  ).all(sessionId) as Array<{ id: string; rowid: number; role: string }>;
}

export function truncateMessagesAfter(sessionId: string, keepUpToRowid: number): number {
  const db = getDb();
  const result = db.prepare(
    'DELETE FROM messages WHERE session_id = ? AND rowid > ?'
  ).run(sessionId, keepUpToRowid);
  // Reset SDK session ID — after truncation, old checkpoint chain is broken
  db.prepare('UPDATE chat_sessions SET sdk_session_id = ? WHERE id = ?').run('', sessionId);
  return result.changes;
}

// ==========================================
// Settings Operations
// ==========================================

export function getSetting(key: string): string | undefined {
  const db = getDb();
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value;
}

export function setSetting(key: string, value: string): void {
  const db = getDb();
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

export function deleteSetting(key: string): void {
  const db = getDb();
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

export function getAllSettings(): SettingsMap {
  const db = getDb();
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const settings: SettingsMap = {};
  for (const row of rows) {
    settings[row.key] = row.value;
  }
  return settings;
}

// ==========================================
// Session Status Operations
// ==========================================

export function updateSessionStatus(id: string, status: 'active' | 'archived'): void {
  const db = getDb();
  db.prepare('UPDATE chat_sessions SET status = ? WHERE id = ?').run(status, id);
}

// ==========================================
// Task Operations
// ==========================================

export function getTasksBySession(sessionId: string): TaskItem[] {
  const db = getDb();
  return db.prepare('SELECT * FROM tasks WHERE session_id = ? ORDER BY sort_order ASC, created_at ASC').all(sessionId) as TaskItem[];
}

export function getTask(id: string): TaskItem | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskItem | undefined;
}

export function createTask(sessionId: string, title: string, description?: string): TaskItem {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  db.prepare(
    'INSERT INTO tasks (id, session_id, title, status, description, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, sessionId, title, 'pending', description || null, 'user', now, now);

  return getTask(id)!;
}

export function updateTask(id: string, updates: { title?: string; status?: TaskStatus; description?: string }): TaskItem | undefined {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const existing = getTask(id);
  if (!existing) return undefined;

  const title = updates.title ?? existing.title;
  const status = updates.status ?? existing.status;
  const description = updates.description !== undefined ? updates.description : existing.description;

  db.prepare(
    'UPDATE tasks SET title = ?, status = ?, description = ?, updated_at = ? WHERE id = ?'
  ).run(title, status, description, now, id);

  return getTask(id);
}

export function deleteTask(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  return result.changes > 0;
}

/**
 * Sync SDK tasks (from TodoWrite tool) into the tasks table.
 * Replace-all strategy: delete all source='sdk' tasks for this session,
 * then insert the new list. User-created tasks (source='user') are untouched.
 */
export function syncSdkTasks(
  sessionId: string,
  todos: Array<{ id: string; content: string; status: string; activeForm?: string }>
): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  // Map SDK status to local TaskStatus
  const mapStatus = (s: string): TaskStatus => {
    switch (s) {
      case 'completed': return 'completed';
      case 'in_progress': return 'in_progress';
      case 'pending': return 'pending';
      default: return 'pending';
    }
  };

  console.log('[db] syncSdkTasks:', sessionId, 'todos count:', todos.length);

  const txn = db.transaction(() => {
    // Delete all SDK-sourced tasks for this session
    db.prepare("DELETE FROM tasks WHERE session_id = ? AND source = 'sdk'").run(sessionId);

    // Insert new SDK tasks with stable sort_order
    const insert = db.prepare(
      'INSERT INTO tasks (id, session_id, title, status, description, source, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    for (let i = 0; i < todos.length; i++) {
      const todo = todos[i];
      const taskId = `sdk-${sessionId}-${todo.id}`;
      insert.run(taskId, sessionId, todo.content, mapStatus(todo.status), todo.activeForm || null, 'sdk', i, now, now);
    }
  });
  txn();
}

// ==========================================
// API Provider Operations
// ==========================================

export function getAllProviders(): ApiProvider[] {
  const db = getDb();
  return db.prepare('SELECT * FROM api_providers ORDER BY sort_order ASC, created_at ASC').all() as ApiProvider[];
}

export function getProvider(id: string): ApiProvider | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM api_providers WHERE id = ?').get(id) as ApiProvider | undefined;
}

export function createProvider(data: CreateProviderRequest): ApiProvider {
  const db = getDb();
  const id = generateProviderId(data);
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  const maxRow = db.prepare('SELECT MAX(sort_order) as max_order FROM api_providers').get() as { max_order: number | null };
  const sortOrder = data.sort_order ?? (maxRow.max_order ?? -1) + 1;

  db.prepare(
    `INSERT INTO api_providers (id, name, protocol, base_url, api_key, sort_order, headers_json, role_models_json, options_json, preset_key, is_builtin, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    data.name || '',
    data.protocol || '',
    data.base_url || '',
    data.api_key || '',
    sortOrder,
    data.headers_json || '{}',
    data.role_models_json || '{}',
    data.options_json || '{}',
    data.preset_key || null,
    data.is_builtin || 0,
    data.notes || '',
    now,
    now,
  );

  return getProvider(id)!;
}

export function updateProvider(id: string, data: UpdateProviderRequest): ApiProvider | undefined {
  const db = getDb();
  const existing = getProvider(id);
  if (!existing) return undefined;

  if (existing.is_builtin) {
    delete data.api_key;
    delete data.base_url;
  }

  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const name = data.name ?? existing.name;
  const protocol = data.protocol ?? existing.protocol;
  const baseUrl = data.base_url ?? existing.base_url;
  const isMasked = data.api_key != null && data.api_key.includes('•');
  const apiKey = (data.api_key == null || isMasked) ? existing.api_key : data.api_key;
  const headersJson = data.headers_json ?? existing.headers_json;
  const roleModelsJson = data.role_models_json ?? existing.role_models_json;
  const optionsJson = data.options_json ?? existing.options_json;
  const notes = data.notes ?? existing.notes;
  const sortOrder = data.sort_order ?? existing.sort_order;

  db.prepare(
    `UPDATE api_providers SET name = ?, protocol = ?, base_url = ?, api_key = ?,
     headers_json = ?, role_models_json = ?, options_json = ?,
     notes = ?, sort_order = ?, updated_at = ? WHERE id = ?`
  ).run(name, protocol, baseUrl, apiKey, headersJson, roleModelsJson, optionsJson, notes, sortOrder, now, id);

  return getProvider(id);
}

export function deleteProvider(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM api_providers WHERE id = ?').run(id);
  return result.changes > 0;
}

// ── Provider Options ────────────────────────────────────────────

/**
 * Get options for a provider.
 * For __global__, reads global default model settings.
 * For DB providers, reads from options_json column.
 */
export function getProviderOptions(providerId: string): import('@/types').ProviderOptions {
  if (providerId === '__global__') {
    const defaultModel = getSetting('global_default_model') || undefined;
    const defaultModelProvider = getSetting('global_default_model_provider') || undefined;
    return {
      ...(defaultModel ? { default_model: defaultModel } : {}),
      ...(defaultModelProvider ? { default_model_provider: defaultModelProvider } : {}),
    };
  }
  const provider = getProvider(providerId);
  if (!provider) return {};
  try {
    return JSON.parse(provider.options_json || '{}');
  } catch { return {}; }
}

/**
 * Set options for a provider.
 * For __global__, writes global default model settings.
 * For DB providers, writes to options_json column.
 */
export function setProviderOptions(providerId: string, options: import('@/types').ProviderOptions): void {
  if (providerId === '__global__') {
    if (options.default_model !== undefined) setSetting('global_default_model', options.default_model);
    if (options.default_model_provider !== undefined) setSetting('global_default_model_provider', options.default_model_provider);
    if ((options as Record<string, unknown>).legacy_default_provider_id !== undefined) {
      setSetting('default_provider_id', (options as Record<string, unknown>).legacy_default_provider_id as string);
    }
    return;
  }
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare('UPDATE api_providers SET options_json = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(options), now, providerId);
}

// ── Provider Models ─────────────────────────────────────────────

export function getModelsForProvider(providerId: string): import('@/types').ProviderModel[] {
  const db = getDb();
  return db.prepare(
    'SELECT * FROM provider_models WHERE provider_id = ? AND enabled = 1 ORDER BY sort_order ASC, created_at ASC'
  ).all(providerId) as import('@/types').ProviderModel[];
}

export function upsertProviderModel(data: {
  provider_id: string;
  model_id: string;
  display_name?: string;
  capabilities_json?: string;
  variants_json?: string;
  sort_order?: number;
  enabled?: number;
}): void {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT INTO provider_models (id, provider_id, model_id, display_name, capabilities_json, variants_json, sort_order, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(provider_id, model_id) DO UPDATE SET
       display_name = excluded.display_name,
       capabilities_json = excluded.capabilities_json,
       variants_json = excluded.variants_json,
       sort_order = excluded.sort_order,
       enabled = excluded.enabled`
  ).run(
    id,
    data.provider_id,
    data.model_id,
    data.display_name || '',
    data.capabilities_json || '{}',
    data.variants_json || '{}',
    data.sort_order ?? 0,
    data.enabled ?? 1,
    now,
  );
}

export function deleteProviderModel(providerId: string, modelId: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM provider_models WHERE provider_id = ? AND model_id = ?').run(providerId, modelId);
  return result.changes > 0;
}

// ==========================================
// Media Job Operations
// ==========================================

const DEFAULT_BATCH_CONFIG: BatchConfig = {
  concurrency: 2,
  maxRetries: 2,
  retryDelayMs: 2000,
};

export function createMediaJob(params: {
  sessionId?: string;
  docPaths?: string[];
  stylePrompt?: string;
  batchConfig?: Partial<BatchConfig>;
  totalItems: number;
}): MediaJob {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const config = { ...DEFAULT_BATCH_CONFIG, ...params.batchConfig };

  db.prepare(
    `INSERT INTO media_jobs (id, session_id, status, doc_paths, style_prompt, batch_config, total_items, completed_items, failed_items, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`
  ).run(
    id,
    params.sessionId || null,
    'planned',
    JSON.stringify(params.docPaths || []),
    params.stylePrompt || '',
    JSON.stringify(config),
    params.totalItems,
    now,
    now,
  );

  return getMediaJob(id)!;
}

export function getMediaJob(id: string): MediaJob | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM media_jobs WHERE id = ?').get(id) as MediaJob | undefined;
}

export function getMediaJobsBySession(sessionId: string): MediaJob[] {
  const db = getDb();
  return db.prepare('SELECT * FROM media_jobs WHERE session_id = ? ORDER BY created_at DESC').all(sessionId) as MediaJob[];
}

export function getAllMediaJobs(limit = 50, offset = 0): MediaJob[] {
  const db = getDb();
  return db.prepare('SELECT * FROM media_jobs ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit, offset) as MediaJob[];
}

export function updateMediaJobStatus(id: string, status: MediaJobStatus): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const completedAt = (status === 'completed' || status === 'cancelled' || status === 'failed') ? now : null;

  db.prepare(
    'UPDATE media_jobs SET status = ?, updated_at = ?, completed_at = COALESCE(?, completed_at) WHERE id = ?'
  ).run(status, now, completedAt, id);
}

export function updateMediaJobCounters(id: string): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(`
    UPDATE media_jobs SET
      completed_items = (SELECT COUNT(*) FROM media_job_items WHERE job_id = ? AND status = 'completed'),
      failed_items = (SELECT COUNT(*) FROM media_job_items WHERE job_id = ? AND status = 'failed'),
      updated_at = ?
    WHERE id = ?
  `).run(id, id, now, id);
}

export function deleteMediaJob(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM media_jobs WHERE id = ?').run(id);
  return result.changes > 0;
}

// ==========================================
// Media Job Item Operations
// ==========================================

export function createMediaJobItems(jobId: string, items: Array<{
  prompt: string;
  aspectRatio?: string;
  imageSize?: string;
  model?: string;
  tags?: string[];
  sourceRefs?: string[];
}>): MediaJobItem[] {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const insertStmt = db.prepare(
    `INSERT INTO media_job_items (id, job_id, idx, prompt, aspect_ratio, image_size, model, tags, source_refs, status, retry_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`
  );

  const ids: string[] = [];
  const transaction = db.transaction(() => {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const id = crypto.randomBytes(16).toString('hex');
      ids.push(id);
      insertStmt.run(
        id, jobId, i,
        item.prompt,
        item.aspectRatio || '1:1',
        item.imageSize || '1K',
        item.model || '',
        JSON.stringify(item.tags || []),
        JSON.stringify(item.sourceRefs || []),
        now, now,
      );
    }
  });
  transaction();

  return ids.map(id => db.prepare('SELECT * FROM media_job_items WHERE id = ?').get(id) as MediaJobItem);
}

export function getMediaJobItems(jobId: string): MediaJobItem[] {
  const db = getDb();
  return db.prepare('SELECT * FROM media_job_items WHERE job_id = ? ORDER BY idx ASC').all(jobId) as MediaJobItem[];
}

export function getMediaJobItem(id: string): MediaJobItem | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM media_job_items WHERE id = ?').get(id) as MediaJobItem | undefined;
}

export function getPendingJobItems(jobId: string, maxRetries: number): MediaJobItem[] {
  const db = getDb();
  return db.prepare(
    `SELECT * FROM media_job_items
     WHERE job_id = ? AND (status = 'pending' OR (status = 'failed' AND retry_count < ?))
     ORDER BY idx ASC`
  ).all(jobId, maxRetries) as MediaJobItem[];
}

export function updateMediaJobItem(id: string, updates: {
  status?: MediaJobItemStatus;
  retryCount?: number;
  resultMediaGenerationId?: string | null;
  error?: string | null;
  prompt?: string;
  aspectRatio?: string;
  imageSize?: string;
  tags?: string[];
}): MediaJobItem | undefined {
  const db = getDb();
  const existing = getMediaJobItem(id);
  if (!existing) return undefined;

  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(`
    UPDATE media_job_items SET
      status = ?,
      retry_count = ?,
      result_media_generation_id = ?,
      error = ?,
      prompt = ?,
      aspect_ratio = ?,
      image_size = ?,
      tags = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    updates.status ?? existing.status,
    updates.retryCount ?? existing.retry_count,
    updates.resultMediaGenerationId !== undefined ? updates.resultMediaGenerationId : existing.result_media_generation_id,
    updates.error !== undefined ? updates.error : existing.error,
    updates.prompt ?? existing.prompt,
    updates.aspectRatio ?? existing.aspect_ratio,
    updates.imageSize ?? existing.image_size,
    updates.tags ? JSON.stringify(updates.tags) : existing.tags,
    now,
    id,
  );

  return getMediaJobItem(id);
}

export function cancelPendingJobItems(jobId: string): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    "UPDATE media_job_items SET status = 'cancelled', updated_at = ? WHERE job_id = ? AND status IN ('pending', 'failed')"
  ).run(now, jobId);
}

// ==========================================
// Media Context Event Operations
// ==========================================

export function createContextEvent(params: {
  sessionId: string;
  jobId: string;
  payload: Record<string, unknown>;
  syncMode?: 'manual' | 'auto_batch';
}): MediaContextEvent {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  db.prepare(
    `INSERT INTO media_context_events (id, session_id, job_id, payload, sync_mode, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, params.sessionId, params.jobId, JSON.stringify(params.payload), params.syncMode || 'manual', now);

  return db.prepare('SELECT * FROM media_context_events WHERE id = ?').get(id) as MediaContextEvent;
}

export function markContextEventSynced(id: string): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare('UPDATE media_context_events SET synced_at = ? WHERE id = ?').run(now, id);
}

// ==========================================
// Session Runtime Lock Operations
// ==========================================

/**
 * Acquire an exclusive lock for a session.
 * Uses SQLite's single-writer guarantee: within a transaction, delete expired
 * locks then INSERT. PK conflict = already locked → return false.
 */
export function acquireSessionLock(
  sessionId: string,
  lockId: string,
  owner: string,
  ttlSec: number = 300,
): boolean {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString().replace('T', ' ').split('.')[0];

  const txn = db.transaction(() => {
    // Delete expired locks first
    db.prepare("DELETE FROM session_runtime_locks WHERE expires_at < ?").run(now);
    // Try to insert — PK conflict means session is already locked
    try {
      db.prepare(
        'INSERT INTO session_runtime_locks (session_id, lock_id, owner, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(sessionId, lockId, owner, expiresAt, now, now);
      return true;
    } catch {
      return false;
    }
  });

  return txn();
}

/**
 * Renew an existing session lock by extending its expiry.
 */
export function renewSessionLock(
  sessionId: string,
  lockId: string,
  ttlSec: number = 300,
): boolean {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const expiresAt = new Date(Date.now() + ttlSec * 1000).toISOString().replace('T', ' ').split('.')[0];

  const result = db.prepare(
    'UPDATE session_runtime_locks SET expires_at = ?, updated_at = ? WHERE session_id = ? AND lock_id = ?'
  ).run(expiresAt, now, sessionId, lockId);

  return result.changes > 0;
}

/**
 * Release a session lock.
 */
export function releaseSessionLock(sessionId: string, lockId: string): boolean {
  const db = getDb();
  const result = db.prepare(
    'DELETE FROM session_runtime_locks WHERE session_id = ? AND lock_id = ?'
  ).run(sessionId, lockId);
  return result.changes > 0;
}

/**
 * Update the runtime status of a session.
 */
export function setSessionRuntimeStatus(
  sessionId: string,
  status: string,
  error?: string,
): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    'UPDATE chat_sessions SET runtime_status = ?, runtime_updated_at = ?, runtime_error = ? WHERE id = ?'
  ).run(status, now, error || '', sessionId);
}

// ==========================================
// Permission Request Operations
// ==========================================

/**
 * Create a pending permission request record in DB.
 */
export function createPermissionRequest(params: {
  id: string;
  sessionId: string;
  sdkSessionId?: string;
  toolName: string;
  toolInput: string;
  decisionReason?: string;
  expiresAt: string;
}): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO permission_requests (id, session_id, sdk_session_id, tool_name, tool_input, decision_reason, status, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
  ).run(
    params.id,
    params.sessionId,
    params.sdkSessionId || '',
    params.toolName,
    params.toolInput,
    params.decisionReason || '',
    params.expiresAt,
  );
}

/**
 * Resolve a pending permission request. Only updates if status is still 'pending'.
 * Returns true if the request was found and resolved, false otherwise.
 */
export function resolvePermissionRequest(
  id: string,
  status: 'allow' | 'deny' | 'timeout' | 'aborted',
  opts?: {
    updatedPermissions?: unknown[];
    updatedInput?: Record<string, unknown>;
    message?: string;
  },
): boolean {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const result = db.prepare(
    `UPDATE permission_requests
     SET status = ?, resolved_at = ?, updated_permissions = ?, updated_input = ?, message = ?
     WHERE id = ? AND status = 'pending'`
  ).run(
    status,
    now,
    JSON.stringify(opts?.updatedPermissions || []),
    opts?.updatedInput ? JSON.stringify(opts.updatedInput) : null,
    opts?.message || '',
    id,
  );
  return result.changes > 0;
}

/**
 * Expire all pending permission requests that have passed their expiry time.
 */
export function expirePermissionRequests(now?: string): number {
  const db = getDb();
  const cutoff = now || new Date().toISOString().replace('T', ' ').split('.')[0];
  const result = db.prepare(
    `UPDATE permission_requests
     SET status = 'timeout', resolved_at = ?, message = 'Expired'
     WHERE status = 'pending' AND expires_at < ?`
  ).run(cutoff, cutoff);
  return result.changes;
}

/**
 * Get a permission request by ID.
 */
export function getPermissionRequest(id: string): {
  id: string;
  session_id: string;
  sdk_session_id: string;
  tool_name: string;
  tool_input: string;
  decision_reason: string;
  status: string;
  updated_permissions: string;
  updated_input: string | null;
  message: string;
  created_at: string;
  expires_at: string;
  resolved_at: string | null;
} | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM permission_requests WHERE id = ?').get(id) as ReturnType<typeof getPermissionRequest>;
}

// ==========================================
// Bridge: Channel Binding Operations
// ==========================================

export function getChannelBinding(channelType: ChannelType, chatId: string): ChannelBinding | undefined {
  const db = getDb();
  const row = db.prepare(
    'SELECT * FROM channel_bindings WHERE channel_type = ? AND chat_id = ?'
  ).get(channelType, chatId) as {
    id: string; channel_type: string; chat_id: string; yione_session_id: string;
    sdk_session_id: string; working_directory: string; model: string; mode: string;
    active: number; created_at: string; updated_at: string;
  } | undefined;
  if (!row) return undefined;
  return {
    id: row.id,
    channelType: row.channel_type as ChannelType,
    chatId: row.chat_id,
    yioneSessionId: row.yione_session_id,
    sdkSessionId: row.sdk_session_id,
    workingDirectory: row.working_directory,
    model: row.model,
    mode: row.mode as 'code' | 'plan' | 'ask',
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function upsertChannelBinding(params: {
  channelType: ChannelType;
  chatId: string;
  yioneSessionId: string;
  sdkSessionId?: string;
  workingDirectory?: string;
  model?: string;
  mode?: 'code' | 'plan' | 'ask';
}): ChannelBinding {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const existing = getChannelBinding(params.channelType, params.chatId);

  if (existing) {
    db.prepare(
      `UPDATE channel_bindings SET yione_session_id = ?, sdk_session_id = ?, working_directory = ?, model = ?, mode = ?, updated_at = ?
       WHERE channel_type = ? AND chat_id = ?`
    ).run(
      params.yioneSessionId,
      params.sdkSessionId ?? existing.sdkSessionId,
      params.workingDirectory ?? existing.workingDirectory,
      params.model ?? existing.model,
      params.mode ?? existing.mode,
      now,
      params.channelType,
      params.chatId,
    );
  } else {
    const id = crypto.randomBytes(16).toString('hex');
    db.prepare(
      `INSERT INTO channel_bindings (id, channel_type, chat_id, yione_session_id, sdk_session_id, working_directory, model, mode, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      id,
      params.channelType,
      params.chatId,
      params.yioneSessionId,
      params.sdkSessionId || '',
      params.workingDirectory || '',
      params.model || '',
      params.mode || 'code',
      now,
      now,
    );
  }

  return getChannelBinding(params.channelType, params.chatId)!;
}

export function listChannelBindings(channelType?: ChannelType): ChannelBinding[] {
  const db = getDb();
  let rows: Array<{
    id: string; channel_type: string; chat_id: string; yione_session_id: string;
    sdk_session_id: string; working_directory: string; model: string; mode: string;
    active: number; created_at: string; updated_at: string;
  }>;

  if (channelType) {
    rows = db.prepare('SELECT * FROM channel_bindings WHERE channel_type = ? ORDER BY updated_at DESC').all(channelType) as typeof rows;
  } else {
    rows = db.prepare('SELECT * FROM channel_bindings ORDER BY updated_at DESC').all() as typeof rows;
  }

  return rows.map(row => ({
    id: row.id,
    channelType: row.channel_type as ChannelType,
    chatId: row.chat_id,
    yioneSessionId: row.yione_session_id,
    sdkSessionId: row.sdk_session_id,
    workingDirectory: row.working_directory,
    model: row.model,
    mode: row.mode as 'code' | 'plan' | 'ask',
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export function updateChannelBinding(
  id: string,
  updates: Partial<Pick<ChannelBinding, 'sdkSessionId' | 'workingDirectory' | 'model' | 'mode' | 'active'>>,
): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const sets: string[] = ['updated_at = ?'];
  const values: unknown[] = [now];

  if (updates.sdkSessionId !== undefined) { sets.push('sdk_session_id = ?'); values.push(updates.sdkSessionId); }
  if (updates.workingDirectory !== undefined) { sets.push('working_directory = ?'); values.push(updates.workingDirectory); }
  if (updates.model !== undefined) { sets.push('model = ?'); values.push(updates.model); }
  if (updates.mode !== undefined) { sets.push('mode = ?'); values.push(updates.mode); }
  if (updates.active !== undefined) { sets.push('active = ?'); values.push(updates.active ? 1 : 0); }

  values.push(id);
  db.prepare(`UPDATE channel_bindings SET ${sets.join(', ')} WHERE id = ?`).run(...values);
}

// ==========================================
// Bridge: Channel Offset Operations
// ==========================================

export function getChannelOffset(channelType: ChannelType | string): string {
  const db = getDb();
  const row = db.prepare('SELECT offset_value FROM channel_offsets WHERE channel_type = ?').get(channelType) as { offset_value: string } | undefined;
  return row?.offset_value || '0';
}

export function setChannelOffset(channelType: ChannelType | string, offsetValue: string): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT INTO channel_offsets (channel_type, offset_value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(channel_type) DO UPDATE SET offset_value = excluded.offset_value, updated_at = excluded.updated_at`
  ).run(channelType, offsetValue, now);
}

// ==========================================
// Bridge: Dedup Operations
// ==========================================

export function checkDedup(dedupKey: string): boolean {
  const db = getDb();
  const row = db.prepare('SELECT 1 FROM channel_dedupe WHERE dedup_key = ?').get(dedupKey);
  return !!row;
}

export function insertDedup(dedupKey: string, ttlMs: number = 24 * 60 * 60 * 1000): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const expiresAt = new Date(Date.now() + ttlMs).toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT OR IGNORE INTO channel_dedupe (dedup_key, created_at, expires_at) VALUES (?, ?, ?)`
  ).run(dedupKey, now, expiresAt);
}

export function cleanupExpiredDedup(): number {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const result = db.prepare('DELETE FROM channel_dedupe WHERE expires_at < ?').run(now);
  return result.changes;
}

// ==========================================
// Bridge: Outbound Ref Operations
// ==========================================

export function insertOutboundRef(params: {
  channelType: ChannelType;
  chatId: string;
  yioneSessionId: string;
  platformMessageId: string;
  purpose?: string;
}): void {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT INTO channel_outbound_refs (id, channel_type, chat_id, yione_session_id, platform_message_id, purpose, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, params.channelType, params.chatId, params.yioneSessionId, params.platformMessageId, params.purpose || 'response', now);
}

export function getOutboundRefs(yioneSessionId: string): Array<{
  id: string;
  channelType: ChannelType;
  chatId: string;
  platformMessageId: string;
  purpose: string;
  createdAt: string;
}> {
  const db = getDb();
  const rows = db.prepare(
    'SELECT * FROM channel_outbound_refs WHERE yione_session_id = ? ORDER BY created_at DESC'
  ).all(yioneSessionId) as Array<{
    id: string; channel_type: string; chat_id: string; yione_session_id: string;
    platform_message_id: string; purpose: string; created_at: string;
  }>;
  return rows.map(r => ({
    id: r.id,
    channelType: r.channel_type as ChannelType,
    chatId: r.chat_id,
    platformMessageId: r.platform_message_id,
    purpose: r.purpose,
    createdAt: r.created_at,
  }));
}

// ==========================================
// Bridge: Audit Log Operations
// ==========================================

export function insertAuditLog(params: {
  channelType: ChannelType;
  chatId: string;
  direction: 'inbound' | 'outbound';
  messageId?: string;
  summary?: string;
}): void {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT INTO channel_audit_logs (id, channel_type, chat_id, direction, message_id, summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, params.channelType, params.chatId, params.direction, params.messageId || '', params.summary || '', now);
}

export function getAuditLogs(channelType: ChannelType, chatId: string, limit: number = 50): Array<{
  id: string;
  channelType: ChannelType;
  chatId: string;
  direction: 'inbound' | 'outbound';
  messageId: string;
  summary: string;
  createdAt: string;
}> {
  const db = getDb();
  const rows = db.prepare(
    'SELECT * FROM channel_audit_logs WHERE channel_type = ? AND chat_id = ? ORDER BY created_at DESC LIMIT ?'
  ).all(channelType, chatId, limit) as Array<{
    id: string; channel_type: string; chat_id: string; direction: string;
    message_id: string; summary: string; created_at: string;
  }>;
  return rows.map(r => ({
    id: r.id,
    channelType: r.channel_type as ChannelType,
    chatId: r.chat_id,
    direction: r.direction as 'inbound' | 'outbound',
    messageId: r.message_id,
    summary: r.summary,
    createdAt: r.created_at,
  }));
}

// ==========================================
// Bridge: Permission Link Operations
// ==========================================

export function insertPermissionLink(params: {
  permissionRequestId: string;
  channelType: ChannelType;
  chatId: string;
  messageId: string;
  toolName?: string;
  suggestions?: string;
}): void {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT INTO channel_permission_links (id, permission_request_id, channel_type, chat_id, message_id, tool_name, suggestions, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, params.permissionRequestId, params.channelType, params.chatId, params.messageId, params.toolName || '', params.suggestions || '', now);
}

export function getPermissionLink(permissionRequestId: string): {
  id: string;
  permissionRequestId: string;
  channelType: ChannelType;
  chatId: string;
  messageId: string;
  toolName: string;
  suggestions: string;
  resolved: boolean;
  createdAt: string;
} | undefined {
  const db = getDb();
  const row = db.prepare(
    'SELECT * FROM channel_permission_links WHERE permission_request_id = ?'
  ).get(permissionRequestId) as {
    id: string; permission_request_id: string; channel_type: string;
    chat_id: string; message_id: string; tool_name: string;
    suggestions: string; resolved: number; created_at: string;
  } | undefined;
  if (!row) return undefined;
  return {
    id: row.id,
    permissionRequestId: row.permission_request_id,
    channelType: row.channel_type as ChannelType,
    chatId: row.chat_id,
    messageId: row.message_id,
    toolName: row.tool_name,
    suggestions: row.suggestions,
    resolved: row.resolved === 1,
    createdAt: row.created_at,
  };
}

/**
 * Atomically mark a permission link as resolved.
 * Uses `resolved = 0` in the WHERE clause to prevent double-resolution races.
 * Returns true if the row was actually updated (i.e., it was not already resolved).
 */
export function markPermissionLinkResolved(permissionRequestId: string): boolean {
  const db = getDb();
  const result = db.prepare(
    'UPDATE channel_permission_links SET resolved = 1 WHERE permission_request_id = ? AND resolved = 0'
  ).run(permissionRequestId);
  return result.changes > 0;
}

// ==========================================
// WeChat Account Operations
// ==========================================

export interface WeixinAccountRow {
  account_id: string;
  user_id: string;
  base_url: string;
  cdn_base_url: string;
  token: string;
  name: string;
  enabled: number;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export function listWeixinAccounts(): WeixinAccountRow[] {
  const db = getDb();
  return db.prepare('SELECT * FROM weixin_accounts ORDER BY created_at DESC').all() as WeixinAccountRow[];
}

export function getWeixinAccount(accountId: string): WeixinAccountRow | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM weixin_accounts WHERE account_id = ?').get(accountId) as WeixinAccountRow | undefined;
}

export function upsertWeixinAccount(params: {
  accountId: string;
  userId?: string;
  baseUrl?: string;
  cdnBaseUrl?: string;
  token?: string;
  name?: string;
  enabled?: boolean;
}): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(`
    INSERT INTO weixin_accounts (account_id, user_id, base_url, cdn_base_url, token, name, enabled, last_login_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET
      user_id = COALESCE(excluded.user_id, weixin_accounts.user_id),
      base_url = COALESCE(excluded.base_url, weixin_accounts.base_url),
      cdn_base_url = COALESCE(excluded.cdn_base_url, weixin_accounts.cdn_base_url),
      token = COALESCE(excluded.token, weixin_accounts.token),
      name = COALESCE(excluded.name, weixin_accounts.name),
      enabled = excluded.enabled,
      last_login_at = excluded.last_login_at,
      updated_at = excluded.updated_at
  `).run(
    params.accountId,
    params.userId || '',
    params.baseUrl || '',
    params.cdnBaseUrl || '',
    params.token || '',
    params.name || '',
    params.enabled !== false ? 1 : 0,
    now,
    now,
    now,
  );
}

export function deleteWeixinAccount(accountId: string): boolean {
  const db = getDb();
  // Also clean up context tokens and offsets
  db.prepare('DELETE FROM weixin_context_tokens WHERE account_id = ?').run(accountId);
  db.prepare('DELETE FROM channel_offsets WHERE channel_type = ?').run(`weixin:${accountId}`);
  const result = db.prepare('DELETE FROM weixin_accounts WHERE account_id = ?').run(accountId);
  return result.changes > 0;
}

export function setWeixinAccountEnabled(accountId: string, enabled: boolean): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    'UPDATE weixin_accounts SET enabled = ?, updated_at = ? WHERE account_id = ?'
  ).run(enabled ? 1 : 0, now, accountId);
}

export function getWeixinContextToken(accountId: string, peerUserId: string): string | undefined {
  const db = getDb();
  const row = db.prepare(
    'SELECT context_token FROM weixin_context_tokens WHERE account_id = ? AND peer_user_id = ?'
  ).get(accountId, peerUserId) as { context_token: string } | undefined;
  return row?.context_token;
}

export function upsertWeixinContextToken(accountId: string, peerUserId: string, contextToken: string): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(`
    INSERT INTO weixin_context_tokens (account_id, peer_user_id, context_token, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(account_id, peer_user_id) DO UPDATE SET
      context_token = excluded.context_token,
      updated_at = excluded.updated_at
  `).run(accountId, peerUserId, contextToken, now);
}

export function deleteWeixinContextTokensByAccount(accountId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM weixin_context_tokens WHERE account_id = ?').run(accountId);
}

// ==========================================
// User Operations (Auth)
// ==========================================

export function upsertUser(userInfo: import('@/types').UserInfo): import('@/types').User {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  db.prepare(
    `INSERT INTO users (id, username, email, display_name, tenant_id, org_id, roles_json, permissions_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       username = excluded.username,
       email = excluded.email,
       display_name = excluded.display_name,
       tenant_id = excluded.tenant_id,
       org_id = excluded.org_id,
       roles_json = excluded.roles_json,
       permissions_json = excluded.permissions_json,
       updated_at = excluded.updated_at`
  ).run(
    userInfo.id,
    userInfo.username,
    userInfo.email || null,
    userInfo.display_name || null,
    userInfo.tenant_id || null,
    userInfo.org_id || null,
    JSON.stringify(userInfo.roles || []),
    JSON.stringify(userInfo.permissions || []),
    now,
    now,
  );

  return getUser(userInfo.id)!;
}

export function getUser(id: string): import('@/types').User | undefined {
  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as {
    id: string;
    username: string;
    email: string | null;
    display_name: string | null;
    tenant_id: string | null;
    org_id: string | null;
    roles_json: string;
    permissions_json: string;
    created_at: string;
    updated_at: string;
  } | undefined;

  if (!row) return undefined;

  return {
    id: row.id,
    username: row.username,
    email: row.email,
    display_name: row.display_name,
    tenant_id: row.tenant_id,
    org_id: row.org_id,
    roles: JSON.parse(row.roles_json || '[]'),
    permissions: JSON.parse(row.permissions_json || '[]'),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function getCurrentUser(): import('@/types').User | undefined {
  const userId = getSetting('current_user_id');
  if (!userId) return undefined;
  return getUser(userId);
}

export function setCurrentUserId(userId: string): void {
  setSetting('current_user_id', userId);
}

export function clearCurrentUser(): void {
  const db = getDb();
  db.prepare("DELETE FROM settings WHERE key = 'current_user_id'").run();
}

export function deleteUser(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return result.changes > 0;
}

// ==========================================
// Input Draft Operations
// ==========================================

export function getDraft(sessionId: string): { draft_text: string } | null {
  const row = getDb().prepare(`
    SELECT draft_text FROM input_drafts WHERE session_id = ?
  `).get(sessionId);
  return row ? { draft_text: (row as { draft_text: string }).draft_text } : null;
}

export function saveDraft(sessionId: string, draftText: string): void {
  const db = getDb();
  if (draftText.trim() === '') {
    db.prepare(`DELETE FROM input_drafts WHERE session_id = ?`).run(sessionId);
  } else {
    db.prepare(`
      INSERT INTO input_drafts (session_id, draft_text, updated_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(session_id) DO UPDATE SET
        draft_text = excluded.draft_text,
        updated_at = datetime('now')
    `).run(sessionId, draftText);
  }
}

export function deleteDraft(sessionId: string): void {
  getDb().prepare(`DELETE FROM input_drafts WHERE session_id = ?`).run(sessionId);
}

// ==========================================
// Graceful Shutdown
// ==========================================

/**
 * Close the database connection gracefully.
 * In WAL mode, this ensures the WAL is checkpointed and the
 * -wal/-shm files are cleaned up properly.
 */
export function closeDb(): void {
  if (db) {
    try {
      db.close();
      console.log('[db] Database closed gracefully');
    } catch (err) {
      console.warn('[db] Error closing database:', err);
    }
    db = null;
    dbPath = null;
  }
}

// Register shutdown handlers to close the database when the process exits.
// This prevents WAL file accumulation and potential data loss.
function registerShutdownHandlers(): void {
  let shuttingDown = false;

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[db] Received ${signal}, closing database...`);
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { closeAllConversations } = require('./conversation-registry');
      closeAllConversations();
    } catch {
      // best effort
    }
    closeDb();
  };

  // 'exit' fires synchronously when the process is about to exit
  process.on('exit', () => shutdown('exit'));

  // Handle termination signals (Docker stop, systemd, Ctrl+C, etc.)
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
    process.exit(0);
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
    process.exit(0);
  });

  // Handle Windows-specific close events
  if (process.platform === 'win32') {
    process.on('SIGHUP', () => {
      shutdown('SIGHUP');
      process.exit(0);
    });
  }
}

// ==========================================
// Cron Execution Operations
// ==========================================

export function createCronExecution(cronTaskId: string, sessionId: string | null, prompt: string): string {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  db.prepare(
    'INSERT INTO cron_executions (id, cron_task_id, session_id, prompt, status) VALUES (?, ?, ?, ?, ?)'
  ).run(id, cronTaskId, sessionId, prompt, 'running');
  return id;
}

export function createExecutionIfNotExists(
  cronTaskId: string,
  prompt: string,
  scheduledFireTime: number
): string | null {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');

  const result = db.prepare(
    `INSERT OR IGNORE INTO cron_executions
     (id, cron_task_id, session_id, prompt, status, scheduled_fire_time)
     VALUES (?, ?, NULL, ?, 'pending', ?)`
  ).run(id, cronTaskId, prompt, scheduledFireTime);

  if (result.changes === 0) {
    return null;
  }
  return id;
}

export function updateCronExecution(id: string, updates: {
  session_id?: string | null;
  status?: string;
  output?: string;
  error?: string | null;
}): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const setClauses: string[] = [];
  const values: (string | null)[] = [];

  if (updates.session_id !== undefined) {
    setClauses.push('session_id = ?');
    values.push(updates.session_id);
  }
  if (updates.status !== undefined) {
    setClauses.push('status = ?');
    values.push(updates.status);
  }
  if (updates.output !== undefined) {
    setClauses.push('output = ?');
    values.push(updates.output);
  }
  if (updates.error !== undefined) {
    setClauses.push('error = ?');
    values.push(updates.error);
  }
  if (updates.status && ['completed', 'stopped', 'succeeded', 'failed', 'timeout', 'cancelled', 'orphaned'].includes(updates.status)) {
    setClauses.push('completed_at = ?');
    values.push(now);
  }

  if (setClauses.length === 0) return;
  values.push(id);
  db.prepare(`UPDATE cron_executions SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);
}

export function recoverStaleExecutions(): number {
  const db = getDb();

  // Ensure the cron_executions table has been migrated to the new schema.
  // In dev mode, hot-reload can re-invoke this before initDb migration runs.
  ensureCronExecutionsMigration(db);

  const result = db.prepare(
    `UPDATE cron_executions
     SET status = 'orphaned', completed_at = datetime('now')
     WHERE status = 'running'
     AND started_at < datetime('now', '-5 minutes')`
  ).run();

  if (result.changes > 0) {
    console.warn(`[cron] Recovered ${result.changes} orphaned execution(s)`);
  }
  return result.changes;
}

// 获取所有处于 pending 或 running 状态的 cron_task_id 列表，用于调度器扫描和执行
export function getActiveCronExecutionTaskIds(): string[] {
  const db = getDb();
  ensureCronExecutionsMigration(db);
  const rows = db.prepare(
    `SELECT DISTINCT cron_task_id FROM cron_executions
     WHERE status IN ('pending', 'running')`
  ).all() as { cron_task_id: string }[];
  return rows.map((r) => r.cron_task_id);
}

// 获取所有处于 pending 或 running 状态且 started_at 超过指定时间的 cron 执行记录列表，供监控和恢复使用
export function getStaleCronExecutions(timeoutMs: number): CronExecution[] {
  const db = getDb();
  ensureCronExecutionsMigration(db);
  return db.prepare(
    `SELECT * FROM cron_executions
     WHERE status IN ('pending', 'running')
     AND started_at < datetime('now', '-' || ? || ' seconds')`
  ).all(timeoutMs / 1000) as CronExecution[];
}

/**
 * Ensure cron_executions table has the new CHECK constraint and scheduled_fire_time column.
 * Safe to call multiple times — no-op if already migrated.
 */
function ensureCronExecutionsMigration(db: Database.Database): void {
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
}

export function getCronExecutions(cronTaskId: string, limit = 20, offset = 0): CronExecution[] {
  const db = getDb();
  return db.prepare(
    'SELECT * FROM cron_executions WHERE cron_task_id = ? ORDER BY started_at DESC LIMIT ? OFFSET ?'
  ).all(cronTaskId, limit, offset) as CronExecution[];
}

export function getCronExecutionsCount(cronTaskId: string): number {
  const db = getDb();
  const row = db.prepare(
    'SELECT COUNT(*) as count FROM cron_executions WHERE cron_task_id = ?'
  ).get(cronTaskId) as { count: number } | undefined;
  return row?.count ?? 0;
}

export function getCronExecution(id: string): CronExecution | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM cron_executions WHERE id = ?').get(id) as CronExecution | undefined;
}

export function deleteCronExecutionsForTask(cronTaskId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM cron_executions WHERE cron_task_id = ?').run(cronTaskId);
}

export function deleteCronExecution(id: string): void {
  const db = getDb();
  db.prepare('DELETE FROM cron_executions WHERE id = ?').run(id);
}

// ==========================================
// Agent Activation States
// ==========================================

export function getAgentActivationState(agentId: string): boolean {
  const db = getDb();
  const row = db.prepare('SELECT is_active FROM agent_states WHERE agent_id = ?').get(agentId) as { is_active: number } | undefined;
  return row ? row.is_active === 1 : false;
}

export function setAgentActivationState(agentId: string, isActive: boolean): void {
  const db = getDb();
  const activatedAt = isActive ? new Date().toISOString() : null;
  db.prepare(`
    INSERT INTO agent_states (agent_id, is_active, activated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(agent_id) DO UPDATE SET
      is_active = excluded.is_active,
      activated_at = excluded.activated_at
  `).run(agentId, isActive ? 1 : 0, activatedAt);
}

export function getAllAgentActivationStates(): Record<string, boolean> {
  const db = getDb();
  const rows = db.prepare('SELECT agent_id, is_active FROM agent_states').all() as { agent_id: string; is_active: number }[];
  const result: Record<string, boolean> = {};
  for (const row of rows) {
    result[row.agent_id] = row.is_active === 1;
  }
  return result;
}

// ==========================================
// Token Usage Cleanup
// ==========================================

registerShutdownHandlers();

// ==========================================
// Agent Skills (per-agent skill allowlist)
// ==========================================

export function getAgentSkillNames(agentId: string): string[] {
  const db = getDb();
  const rows = db.prepare('SELECT skill_name FROM agent_skills WHERE agent_id = ?').all(agentId) as { skill_name: string }[];
  return rows.map(r => r.skill_name);
}

export interface AgentSkill {
  skillName: string;
  enabled: boolean;
}

export function getAgentSkills(agentId: string): AgentSkill[] {
  const db = getDb();
  const rows = db.prepare('SELECT skill_name, enabled FROM agent_skills WHERE agent_id = ?').all(agentId) as { skill_name: string; enabled: number }[];
  return rows.map(r => ({ skillName: r.skill_name, enabled: r.enabled === 1 }));
}

export function cacheSkillEnabledState(skillName: string, agentId: string, enabled: boolean): void {
  const db = getDb();
  db.prepare(
    'INSERT OR REPLACE INTO skill_enablement_cache (skill_name, agent_id, enabled, deleted_at) VALUES (?, ?, ?, datetime(\'now\'))'
  ).run(skillName, agentId, enabled ? 1 : 0);
}

export function getCachedSkillEnabledState(skillName: string, agentId: string): boolean | null {
  const db = getDb();
  const row = db.prepare(
    'SELECT enabled FROM skill_enablement_cache WHERE skill_name = ? AND agent_id = ?'
  ).get(skillName, agentId) as { enabled: number } | undefined;
  if (!row) return null;
  return row.enabled === 1;
}

export function clearOldSkillCache(maxAgeMs: number): void {
  const db = getDb();
  const minutes = Math.ceil(maxAgeMs / 60000);
  db.prepare(
    `DELETE FROM skill_enablement_cache WHERE deleted_at < datetime('now', '-${minutes} minutes')`
  ).run();
}

export function addAgentSkill(agentId: string, skillName: string, defaultEnabled: boolean = true): void {
  const db = getDb();
  
  // 1. 更新场景：优先用缓存
  const cached = getCachedSkillEnabledState(skillName, agentId);
  if (cached !== null) {
    db.prepare(
      'INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled) VALUES (?, ?, ?)'
    ).run(agentId, skillName, cached ? 1 : 0);
    return;
  }
  
  // 2. 已有记录：保留用户手动设置
  const existing = db.prepare(
    'SELECT 1 FROM agent_skills WHERE agent_id = ? AND skill_name = ?'
  ).get(agentId, skillName);
  if (existing) return;
  
  // 3. 全新添加：使用默认值
  db.prepare(
    'INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled) VALUES (?, ?, ?)'
  ).run(agentId, skillName, defaultEnabled ? 1 : 0);
}

export function syncAgentSkills(agentId: string, skillNames: string[], defaultEnabled: boolean = true): void {
  const db = getDb();
  const current = db.prepare('SELECT skill_name FROM agent_skills WHERE agent_id = ?').all(agentId) as { skill_name: string }[];
  const newNameSet = new Set(skillNames);
  const deleteStmt = db.prepare('DELETE FROM agent_skills WHERE agent_id = ? AND skill_name = ?');
  for (const row of current) {
    if (!newNameSet.has(row.skill_name)) {
      // 删除前保存缓存
      const skillRow = db.prepare('SELECT enabled FROM agent_skills WHERE agent_id = ? AND skill_name = ?').get(agentId, row.skill_name) as { enabled: number } | undefined;
      if (skillRow) {
        cacheSkillEnabledState(row.skill_name, agentId, skillRow.enabled === 1);
      }
      deleteStmt.run(agentId, row.skill_name);
    }
  }
  const insertStmt = db.prepare('INSERT OR IGNORE INTO agent_skills (agent_id, skill_name, enabled) VALUES (?, ?, ?)');
  for (const name of skillNames) {
    const cached = getCachedSkillEnabledState(name, agentId);
    const enabled = cached !== null ? cached : defaultEnabled;
    insertStmt.run(agentId, name, enabled ? 1 : 0);
  }
}

export function setAgentSkillEnabled(agentId: string, skillName: string, enabled: boolean): void {
  const db = getDb();
  db.prepare('UPDATE agent_skills SET enabled = ? WHERE agent_id = ? AND skill_name = ?').run(enabled ? 1 : 0, agentId, skillName);
}

export function isSkillInAgent(agentId: string, skillName: string): boolean {
  const db = getDb();
  const row = db.prepare('SELECT 1 FROM agent_skills WHERE agent_id = ? AND skill_name = ?').get(agentId, skillName);
  return !!row;
}

export function removeAgentSkill(agentId: string, skillName: string): void {
  const db = getDb();
  db.prepare('DELETE FROM agent_skills WHERE agent_id = ? AND skill_name = ?').run(agentId, skillName);
}

export function getAgentsUsingSkill(skillName: string): string[] {
  const db = getDb();
  const rows = db.prepare('SELECT agent_id FROM agent_skills WHERE skill_name = ?').all(skillName) as { agent_id: string }[];
  return rows.map(r => r.agent_id);
}

export function removeSkillFromAllAgents(skillName: string): void {
  const db = getDb();
  db.prepare('DELETE FROM agent_skills WHERE skill_name = ?').run(skillName);
}

export function pruneStaleSkillsFromAllAgents(validSkillNames: string[]): void {
  const db = getDb();
  if (validSkillNames.length === 0) {
    // 全删前保存缓存
    const allRows = db.prepare('SELECT skill_name, agent_id, enabled FROM agent_skills').all() as { skill_name: string; agent_id: string; enabled: number }[];
    for (const row of allRows) {
      cacheSkillEnabledState(row.skill_name, row.agent_id, row.enabled === 1);
    }
    db.prepare('DELETE FROM agent_skills').run();
    return;
  }
  // 部分删除前保存缓存
  const placeholders = validSkillNames.map(() => '?').join(',');
  const staleRows = db.prepare(
    `SELECT skill_name, agent_id, enabled FROM agent_skills WHERE skill_name NOT IN (${placeholders})`
  ).all(...validSkillNames) as { skill_name: string; agent_id: string; enabled: number }[];
  for (const row of staleRows) {
    cacheSkillEnabledState(row.skill_name, row.agent_id, row.enabled === 1);
  }
  db.prepare(`DELETE FROM agent_skills WHERE skill_name NOT IN (${placeholders})`).run(...validSkillNames);
}

export function saveAgentConfigs(agents: Array<{ id: string; config: unknown; subagents?: string[] }>): void {
  const db = getDb();
  const upsert = db.prepare(`
    INSERT INTO agent_configs (agent_id, config_json, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(agent_id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at
  `);
  for (const agent of agents) {
    upsert.run(agent.id, JSON.stringify(agent));
  }
}

export function getAgentConfig(agentId: string): { id: string; config: Record<string, unknown>; subagents?: string[] } | null {
  const db = getDb();
  const row = db.prepare('SELECT config_json FROM agent_configs WHERE agent_id = ?').get(agentId) as { config_json: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.config_json) as { id: string; config: Record<string, unknown>; subagents?: string[] };
  } catch {
    return null;
  }
}

export function getAllAgentConfigs(): Array<{ id: string; config: Record<string, unknown>; subagents?: string[] }> {
  const db = getDb();
  const rows = db.prepare('SELECT config_json FROM agent_configs').all() as { config_json: string }[];
  const result: Array<{ id: string; config: Record<string, unknown>; subagents?: string[] }> = [];
  for (const row of rows) {
    try {
      result.push(JSON.parse(row.config_json) as { id: string; config: Record<string, unknown>; subagents?: string[] });
    } catch { /* skip corrupt rows */ }
  }
  return result;
}
