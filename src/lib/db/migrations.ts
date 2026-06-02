import Database from 'better-sqlite3';
import crypto from 'crypto';
import { VENDOR_PRESETS } from '../provider-catalog';
import { generateProviderId, extractCleanText } from './utils';
import type { ApiProvider } from '@/types';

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
        is_builtin: !!p.is_builtin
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
