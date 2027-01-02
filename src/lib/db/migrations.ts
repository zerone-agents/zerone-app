import crypto from 'crypto';
import path from 'path';
import Database from 'better-sqlite3';
import { backupBeforeSessionSchema } from '../session-store/pre-schema-backup';
import type { DirectorySyncOptions } from '../session-store/directory-sync';
import { registerSessionStoreWriter } from '../session-store/write-barrier';
import { createDiagnosticLogger } from '../diagnostic-log';
import { extractCleanText } from './utils';
import { getSchemaVersion, setSchemaVersion, CANONICAL_SCHEMA_VERSION } from './schema-version';
import { installSessionStoreSchema } from '../session-store/schema';
import { installSessionOrigins } from '../session-store/origins';
import { ensureCronOwnerColumns } from '../cron/owner-schema';
import { backfillCronSourceAttribution } from '../cron/source-attribution-backfill';

export interface InitDbOptions {
  legacyRoot?: string;
  backupParent?: string;
  directorySync?: DirectorySyncOptions;
}

function initDb(db: Database.Database, options: InitDbOptions = {}): void {
  registerSessionStoreWriter(db);
  backupBeforeSessionSchema(db, CANONICAL_SCHEMA_VERSION, options);
  // BEGIN IMMEDIATE serializes initializers and releases the write lock on crash.
  // A committed legacy flag can survive a crash, so never use it to skip migration.
  db.transaction(() => {
    if (getSchemaVersion(db) > CANONICAL_SCHEMA_VERSION) {
      throw new Error('Database uses a newer schema; refusing to downgrade');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS _migration_lock (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        locked INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO _migration_lock (id, locked) VALUES (1, 0);
      UPDATE _migration_lock SET locked = 0 WHERE id = 1 AND locked != 0;
    `);
    runMigrations(db);
    installSessionStoreSchema(db);
    backfillCronSourceAttribution(db);
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS legacy_import_frozen_insert BEFORE INSERT ON messages
      WHEN EXISTS(SELECT 1 FROM sdk_imports WHERE app_session_id=new.session_id AND state!='deleted')
      BEGIN SELECT RAISE(ABORT,'legacy import archive is frozen'); END;
      CREATE TRIGGER IF NOT EXISTS legacy_import_frozen_update BEFORE UPDATE ON messages
      WHEN EXISTS(SELECT 1 FROM sdk_imports WHERE app_session_id IN (old.session_id,new.session_id) AND state!='deleted')
      BEGIN SELECT RAISE(ABORT,'legacy import archive is frozen'); END;
      CREATE TRIGGER IF NOT EXISTS legacy_import_frozen_delete BEFORE DELETE ON messages
      WHEN EXISTS(SELECT 1 FROM sdk_imports WHERE app_session_id=old.session_id AND state!='deleted')
      BEGIN SELECT RAISE(ABORT,'legacy import archive is frozen'); END;
    `);
    installSessionOrigins(db);
    setSchemaVersion(db, CANONICAL_SCHEMA_VERSION);
  }).immediate();
  // Run FTS coverage inspection outside initDb's write transaction so healthy restarts
  // never hold BEGIN IMMEDIATE during ID scans or text extraction.
  ensureFtsIntegrity(db);
}

export { initDb };

/**
 * Canonical schema for 1.0.0. Dumped from a 0.8.0-initialised database
 * (`PRAGMA user_version = 800`) and consolidated into idempotent
 * `CREATE TABLE IF NOT EXISTS` statements. All incremental migration steps
 * have been removed; the schema is installed in one shot.
 */
function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT 'New Chat',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      model TEXT NOT NULL DEFAULT '',
      model_selection_id TEXT NOT NULL DEFAULT '',
      effort TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      working_directory TEXT NOT NULL DEFAULT '',
      sdk_session_id TEXT NOT NULL DEFAULT '',
      project_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      mode TEXT NOT NULL DEFAULT 'code',
      provider_name TEXT NOT NULL DEFAULT '',
      provider_id TEXT NOT NULL DEFAULT '',
      sdk_cwd TEXT NOT NULL DEFAULT '',
      runtime_status TEXT NOT NULL DEFAULT 'idle',
      runtime_updated_at TEXT NOT NULL DEFAULT '',
      runtime_error TEXT NOT NULL DEFAULT '',
      permission_profile TEXT NOT NULL DEFAULT 'default',
      agent_id TEXT NOT NULL DEFAULT '',
      hidden INTEGER NOT NULL DEFAULT 0,
      workspace_directory TEXT NOT NULL DEFAULT '',
      is_user_bound INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'error')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      sdk_checkpoint_uuid TEXT,
      sdk_session_id TEXT,
      hidden INTEGER NOT NULL DEFAULT 0,
      token_usage TEXT,
      feedback TEXT,
      sdk_message_id TEXT,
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
      source TEXT NOT NULL DEFAULT 'user',
      sort_order INTEGER NOT NULL DEFAULT 0,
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
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      preset_key TEXT
    );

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

    CREATE TABLE IF NOT EXISTS provider_presets (
      key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      description_en TEXT NOT NULL DEFAULT '',
      protocol TEXT NOT NULL,
      auth_style TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      default_models_json TEXT NOT NULL DEFAULT '[]',
      fields_json TEXT NOT NULL DEFAULT '[]',
      icon_key TEXT NOT NULL DEFAULT 'default',
      builtin INTEGER NOT NULL DEFAULT 0,
      locked_api_key TEXT NOT NULL DEFAULT '',
      created_at TEXT,
      updated_at TEXT,
      synced_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scenes (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      title_en TEXT NOT NULL DEFAULT '',
      prompt TEXT NOT NULL DEFAULT '',
      prompt_en TEXT NOT NULL DEFAULT '',
      agent TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      synced_at TEXT NOT NULL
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

    CREATE TABLE IF NOT EXISTS channel_bindings (
      id TEXT PRIMARY KEY,
      channel_type TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      zerone_session_id TEXT NOT NULL,
      sdk_session_id TEXT NOT NULL DEFAULT '',
      working_directory TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL DEFAULT 'code' CHECK(mode IN ('code', 'plan', 'ask')),
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (zerone_session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE,
      UNIQUE(channel_type, chat_id)
    );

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

    CREATE TABLE IF NOT EXISTS channel_outbound_refs (
      id TEXT PRIMARY KEY,
      channel_type TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      zerone_session_id TEXT NOT NULL,
      platform_message_id TEXT NOT NULL,
      purpose TEXT NOT NULL DEFAULT 'response',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS channel_audit_logs (
      id TEXT PRIMARY KEY,
      channel_type TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('inbound', 'outbound')),
      message_id TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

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

    CREATE TABLE IF NOT EXISTS channel_configs (
      id TEXT PRIMARY KEY,
      channel_type TEXT NOT NULL,
      account_id TEXT NOT NULL DEFAULT 'default',
      config_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(channel_type, account_id)
    );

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

    CREATE TABLE IF NOT EXISTS weixin_context_tokens (
      account_id TEXT NOT NULL,
      peer_user_id TEXT NOT NULL,
      context_token TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY(account_id, peer_user_id)
    );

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
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      enabled INTEGER NOT NULL DEFAULT 1,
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

    CREATE TABLE IF NOT EXISTS last_conversation_config (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      agent_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      model_selection_id TEXT NOT NULL,
      model TEXT NOT NULL,
      effort TEXT NOT NULL DEFAULT '',
      permission_profile TEXT NOT NULL DEFAULT 'default',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS session_runtime_locks (
      session_id TEXT PRIMARY KEY,
      lock_id TEXT NOT NULL,
      owner TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
    );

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

    CREATE TABLE IF NOT EXISTS cron_tasks (
      id TEXT PRIMARY KEY,
      cron TEXT NOT NULL,
      prompt TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_fired_at INTEGER,
      agent_id TEXT,
      name TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      model_id TEXT,
      provider_id TEXT,
      validation_error TEXT,
      next_run_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS cron_executions (
      id TEXT PRIMARY KEY,
      cron_task_id TEXT NOT NULL,
      session_id TEXT,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running'
        CHECK(status IN ('pending','running','succeeded','failed','skipped','interrupted','timeout')),
      output TEXT,
      error TEXT,
      skip_reason TEXT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      read_at TEXT,
      scheduled_fire_time INTEGER
    );

    CREATE TABLE IF NOT EXISTS cloud_skill_uninstalls (
      skill_name TEXT PRIMARY KEY
    );

    CREATE TABLE IF NOT EXISTS uninstalled_skill_disables (
      skill_name TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      PRIMARY KEY (skill_name, agent_id)
    );

    CREATE TABLE IF NOT EXISTS cloud_skills (
      skill_name TEXT PRIMARY KEY,
      file_hash TEXT,
      type TEXT,
      installed_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS skill_enablement_cache (
      skill_name TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      deleted_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (skill_name, agent_id)
    );

    CREATE TABLE IF NOT EXISTS memory_workspaces (
      id TEXT PRIMARY KEY,
      canonical_path TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS memory_records (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL CHECK(scope IN ('global', 'user', 'workspace')),
      workspace_id TEXT,
      content TEXT NOT NULL,
      importance INTEGER NOT NULL DEFAULT 50 CHECK(importance IN (25, 50, 75, 100)),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived', 'deleted')),
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT,
      CHECK((scope = 'workspace' AND workspace_id IS NOT NULL) OR (scope != 'workspace' AND workspace_id IS NULL)),
      FOREIGN KEY (workspace_id) REFERENCES memory_workspaces(id)
    );

    CREATE TABLE IF NOT EXISTS memory_promotion_receipts (
      workspace_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_revision INTEGER NOT NULL,
      target_id TEXT NOT NULL,
      target_revision INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, source_id, source_revision)
    );

    CREATE TABLE IF NOT EXISTS memory_audit_events (
      id TEXT PRIMARY KEY,
      record_id TEXT,
      scope TEXT NOT NULL DEFAULT 'global' CHECK(scope IN ('global', 'user', 'workspace')),
      operation TEXT NOT NULL CHECK(operation IN ('create', 'update', 'archive', 'restore', 'delete', 'purge')),
      expected_revision INTEGER,
      committed_revision INTEGER,
      before_content TEXT,
      after_content TEXT,
      actor TEXT NOT NULL,
      session_id TEXT,
      workspace_id TEXT,
      source_message_id TEXT,
      reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (workspace_id) REFERENCES memory_workspaces(id)
    );

    CREATE TABLE IF NOT EXISTS memory_summary_checkpoints (
      session_id TEXT PRIMARY KEY,
      summarized_through TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS memory_record_texts USING fts5(
      record_id UNINDEXED,
      content,
      scope UNINDEXED,
      workspace_id UNINDEXED
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS message_texts USING fts5(
      message_id UNINDEXED,
      clean_text,
      session_id UNINDEXED,
      role UNINDEXED,
      created_at UNINDEXED,
      tokenize='unicode61'
    );

    CREATE TABLE IF NOT EXISTS search_index_state (
      name TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('ready', 'building', 'failed')),
      processed INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL DEFAULT 0,
      cursor_rowid INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT OR IGNORE INTO search_index_state (name, version, status)
    VALUES ('session_messages', 1, 'ready');

    CREATE INDEX IF NOT EXISTS idx_messages_session_id ON messages(session_id);
    CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_updated_at ON chat_sessions(updated_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_runtime_status ON chat_sessions(runtime_status);
    CREATE INDEX IF NOT EXISTS idx_tasks_session_id ON tasks(session_id);
    CREATE INDEX IF NOT EXISTS idx_provider_models_provider_id ON provider_models(provider_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_provider_models_provider_model ON provider_models(provider_id, model_id);
    CREATE INDEX IF NOT EXISTS idx_runtime_locks_expires_at ON session_runtime_locks(expires_at);
    CREATE INDEX IF NOT EXISTS idx_permission_session_status ON permission_requests(session_id, status);
    CREATE INDEX IF NOT EXISTS idx_permission_expires_at ON permission_requests(expires_at);
    CREATE INDEX IF NOT EXISTS idx_media_created_at ON media_generations(created_at);
    CREATE INDEX IF NOT EXISTS idx_media_session_id ON media_generations(session_id);
    CREATE INDEX IF NOT EXISTS idx_media_status ON media_generations(status);
    CREATE INDEX IF NOT EXISTS idx_media_jobs_session_id ON media_jobs(session_id);
    CREATE INDEX IF NOT EXISTS idx_media_jobs_status ON media_jobs(status);
    CREATE INDEX IF NOT EXISTS idx_media_job_items_job_id ON media_job_items(job_id);
    CREATE INDEX IF NOT EXISTS idx_media_job_items_status ON media_job_items(status);
    CREATE INDEX IF NOT EXISTS idx_media_context_events_job_id ON media_context_events(job_id);
    CREATE INDEX IF NOT EXISTS idx_channel_bindings_session ON channel_bindings(zerone_session_id);
    CREATE INDEX IF NOT EXISTS idx_channel_bindings_lookup ON channel_bindings(channel_type, chat_id);
    CREATE INDEX IF NOT EXISTS idx_channel_dedupe_expires ON channel_dedupe(expires_at);
    CREATE INDEX IF NOT EXISTS idx_outbound_refs_session ON channel_outbound_refs(zerone_session_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_chat ON channel_audit_logs(channel_type, chat_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON channel_audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_perm_links_request ON channel_permission_links(permission_request_id);
    CREATE INDEX IF NOT EXISTS idx_cron_exec_task ON cron_executions(cron_task_id);
    CREATE INDEX IF NOT EXISTS idx_cron_exec_started ON cron_executions(started_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cron_exec_dedup ON cron_executions(cron_task_id, scheduled_fire_time);
    CREATE INDEX IF NOT EXISTS idx_memory_records_scope_status ON memory_records(scope, workspace_id, status);
    CREATE INDEX IF NOT EXISTS idx_memory_records_injection ON memory_records(scope, workspace_id, status, importance DESC, updated_at DESC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_memory_audit_events_record ON memory_audit_events(record_id, created_at DESC);
  `);

  try {
    db.exec("ALTER TABLE chat_sessions ADD COLUMN model_selection_id TEXT NOT NULL DEFAULT ''");
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('duplicate column name: model_selection_id')) {
      throw error;
    }
  }

  addColumnIfMissing(db, 'cloud_skills', 'installation_id TEXT');
  addColumnIfMissing(db, 'cloud_skills', 'command_names TEXT');
  addColumnIfMissing(db, 'cloud_skill_uninstalls', 'legacy_package INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'cloud_skill_uninstalls', 'target_id TEXT');
  addColumnIfMissing(db, 'cloud_skill_uninstalls', 'skill_type TEXT');
  addColumnIfMissing(db, 'cloud_skill_uninstalls', 'pending_backfill INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'cloud_skills', 'setting_key TEXT');
  addColumnIfMissing(db, 'cloud_skills', 'legacy_package INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'cloud_skills', 'package_id TEXT');
  addColumnIfMissing(db, 'cloud_skills', 'active_version_id TEXT');
  addColumnIfMissing(db, 'cloud_skills', 'version_choice TEXT');
  addColumnIfMissing(db, 'cloud_skills', 'revision INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'agent_skills', 'preference_locked INTEGER NOT NULL DEFAULT 0');
  // Stage 2 managed storage: immutable published versions under the app data
  // directory. Only the version referenced by cloud_skills.active_version_id
  // is ever discovered; unreferenced candidates stay invisible.
  db.exec(`CREATE TABLE IF NOT EXISTS cloud_skill_versions (
    version_id TEXT PRIMARY KEY,
    skill_name TEXT NOT NULL,
    package_id TEXT NOT NULL,
    version TEXT,
    file_hash TEXT,
    root_path TEXT NOT NULL,
    declarations TEXT NOT NULL,
    commands TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_cloud_skill_versions_package
    ON cloud_skill_versions(skill_name, created_at)`);
  addColumnIfMissing(db, 'cloud_skill_versions', 'tree_hash TEXT');
  // Stage 3 migration bookkeeping: maps each legacy install target imported
  // into managed storage to the original directory and content fingerprint.
  // Unchanged legacy copies are excluded from discovery; changed copies are
  // re-verified instead of being permanently hidden by path.
  db.exec(`CREATE TABLE IF NOT EXISTS legacy_skill_imports (
    target_id TEXT PRIMARY KEY,
    skill_name TEXT NOT NULL,
    original_path TEXT NOT NULL,
    content_fingerprint TEXT NOT NULL,
    package_id TEXT NOT NULL,
    version_id TEXT NOT NULL,
    imported_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  // Before confirmation a marker-only install has no package key. Keep
  // legacy opt-outs separate from local rows until that exact install is claimed.
  db.exec(`CREATE TABLE IF NOT EXISTS pending_skill_disables (
    skill_name TEXT NOT NULL,
    target_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    PRIMARY KEY (skill_name, target_id, agent_id)
  )`);
  // Archive unresolved pending disables when an incomplete legacy package is
  // uninstalled so restoring a complete version matches only that installation.
  db.exec(`CREATE TABLE IF NOT EXISTS uninstalled_pending_skill_disables (
    package_name TEXT NOT NULL,
    target_id TEXT NOT NULL,
    skill_name TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    PRIMARY KEY (package_name, target_id, skill_name, agent_id)
  )`);
  // Preserve explicit cloud grants and legacy resets across uninstall + restore
  // so same-named local opt-outs cannot override cloud choices after restore.
  db.exec(`CREATE TABLE IF NOT EXISTS uninstalled_skill_choices (
    skill_name TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    choice TEXT NOT NULL CHECK (choice IN ('enable', 'reset')),
    PRIMARY KEY (skill_name, agent_id)
  )`);
  // Track declarations confirmed on each legacy installation target so moving
  // one SKILL.md away later cannot lose opt-outs or confuse unrelated names.
  db.exec(`CREATE TABLE IF NOT EXISTS legacy_installation_declarations (
    target_id TEXT NOT NULL,
    skill_name TEXT NOT NULL,
    PRIMARY KEY (target_id, skill_name)
  )`);
  // A reset retires legacy inference for this package only. The original
  // row can still be the local copy's only record of a manual disable.
  db.exec(`CREATE TABLE IF NOT EXISTS legacy_skill_resets (
    agent_id TEXT NOT NULL,
    setting_key TEXT NOT NULL,
    PRIMARY KEY (agent_id, setting_key)
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS agent_skills_pending_disables
    ON agent_skills(skill_name) WHERE enabled = 0 AND preference_locked = 0`);
  addColumnIfMissing(db, 'chat_sessions', "effort TEXT NOT NULL DEFAULT ''");

  db.exec(`
    CREATE TABLE IF NOT EXISTS stream_session_revisions (
      session_id TEXT PRIMARY KEY REFERENCES chat_sessions(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK(revision >= 0),
      active_generation_id TEXT
    );
    CREATE TABLE IF NOT EXISTS stream_generations (
      session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      generation_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('running', 'terminal-awaiting-persist', 'persisted-awaiting-reconciliation', 'reconciled')),
      started_at INTEGER NOT NULL,
      terminal_seq INTEGER,
      commit_token TEXT,
      committed_through_seq INTEGER,
      reconciled_at INTEGER,
      PRIMARY KEY(session_id, generation_id)
    );
    CREATE TABLE IF NOT EXISTS stream_generation_messages (
      session_id TEXT NOT NULL,
      generation_id TEXT NOT NULL,
      message_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL,
      PRIMARY KEY(session_id, generation_id, ordinal),
      FOREIGN KEY(session_id, generation_id) REFERENCES stream_generations(session_id, generation_id) ON DELETE CASCADE
    );
  `);
  addColumnIfMissing(db, 'stream_generations', 'interrupted_at INTEGER');
  addColumnIfMissing(db, 'stream_generations', 'terminal_at INTEGER');

  // Continuation metadata is deliberately separate from the four-state
  // persistence/reconciliation machine. Legacy rows keep NULL origin_kind and
  // continuable=0 so they never become auto-resume candidates by default.
  addColumnIfMissing(db, 'stream_generations', 'origin_kind TEXT');
  addColumnIfMissing(db, 'stream_generations', "stop_intent TEXT NOT NULL DEFAULT 'none'");
  addColumnIfMissing(db, 'stream_generations', "business_outcome TEXT NOT NULL DEFAULT 'running'");
  addColumnIfMissing(db, 'stream_generations', 'continuable INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'stream_generations', 'chain_id TEXT');
  // Reserved for P2 crash-recovery budgeting; P0 never triggers automatic resume.
  addColumnIfMissing(db, 'stream_generations', 'auto_continue_used INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'stream_generations', 'task_seq INTEGER');
  addColumnIfMissing(db, 'stream_generations', 'input_version INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'stream_generations', 'last_activity_at INTEGER');
  // Immutable binding snapshot used to preserve expert/provider/model/cwd on
  // manual continuation and reject silent fallback after configuration drift.
  addColumnIfMissing(db, 'stream_generations', 'bound_provider_id TEXT');
  addColumnIfMissing(db, 'stream_generations', 'bound_model TEXT');
  addColumnIfMissing(db, 'stream_generations', 'bound_model_selection_id TEXT');
  addColumnIfMissing(db, 'stream_generations', 'bound_cwd TEXT');
  addColumnIfMissing(db, 'stream_generations', 'bound_agent_id TEXT');
  // Non-sensitive canonical configuration digests; credentials are excluded.
  addColumnIfMissing(db, 'stream_generations', 'bound_provider_digest TEXT');
  addColumnIfMissing(db, 'stream_generations', 'bound_agent_digest TEXT');
  addColumnIfMissing(db, 'stream_generations', 'bound_skill_digest TEXT');
  // Durable end-of-stream evidence persisted before the terminal write so a
  // crash or rejected terminal write cannot later infer completion from last text.
  addColumnIfMissing(db, 'stream_generations', 'stream_end_evidence TEXT');
  addColumnIfMissing(db, 'stream_generations', 'holder_lock_id TEXT');
  // Original trusted-input branch; rollback/branch-switch changes this pointer.
  addColumnIfMissing(db, 'stream_generations', 'bound_branch_id TEXT');
  // Durable pending-steer handoff marker: blocks old-generation manual resume
  // until the queued steering instruction is delivered or withdrawn.
  addColumnIfMissing(db, 'stream_generations', 'pending_steer INTEGER NOT NULL DEFAULT 0');
  // Durable per-generation proof that a trusted owner Cron claim CAS created
  // this input; independent of cron_tasks / cron_executions row retention.
  addColumnIfMissing(db, 'stream_generations', 'cron_source_attributed INTEGER NOT NULL DEFAULT 0');
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_continue_claims (
      session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      parent_generation_id TEXT NOT NULL,
      chain_id TEXT NOT NULL,
      owner_prompt_id TEXT,
      reason TEXT NOT NULL CHECK(reason IN ('manual','update_restart','graceful_restart','crash_recovery')),
      from_version TEXT,
      armed_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','claimed','dispatched','completed','expired','rejected','uncertain')),
      child_generation_id TEXT,
      reject_reason TEXT,
      dispatched_at INTEGER,
      dispatch_attempts INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER,
      PRIMARY KEY(session_id, parent_generation_id),
      FOREIGN KEY(session_id, parent_generation_id) REFERENCES stream_generations(session_id, generation_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_continue_claims_status ON session_continue_claims(status, expires_at);
    CREATE INDEX IF NOT EXISTS idx_continue_claims_session_status ON session_continue_claims(session_id, status);
    CREATE TABLE IF NOT EXISTS session_continue_stop_failures (
      session_id TEXT PRIMARY KEY,
      unresolved_at INTEGER NOT NULL
    );
  `);
  addColumnIfMissing(db, 'session_continue_claims', 'dispatch_attempts INTEGER NOT NULL DEFAULT 0');
  // Process-local claim owner identity lets stale reconciliation distinguish a
  // just-approved pre-start child awaiting dispatch from an orphaned claim.
  addColumnIfMissing(db, 'session_continue_claims', 'owner TEXT');
  // Process identity that actually won dispatch CAS and owns child settlement.
  // Distinct from the process that originally prepared/claimed the continuation.
  addColumnIfMissing(db, 'session_continue_claims', 'dispatcher TEXT');
  // Preparation request that currently owns an unstarted claimed row. Stop
  // revocation is CAS-scoped to this preparation so a stale expired request
  // can never overwrite a handed-off/completed child owned by another request.
  addColumnIfMissing(db, 'session_continue_claims', 'preparation_id TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_continue_preparations (
      preparation_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      parent_generation_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      stop_requested_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_continue_preparations_session ON session_continue_preparations(session_id, started_at);
    CREATE TABLE IF NOT EXISTS session_pending_steers (
      session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL,
      generation_id TEXT,
      state TEXT NOT NULL CHECK(state IN ('pending','delivered','withdrawn')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      delivered_generation_id TEXT,
      PRIMARY KEY(session_id, item_id)
    );
    CREATE INDEX IF NOT EXISTS idx_pending_steers_session_state ON session_pending_steers(session_id, state, created_at);
  `);

  // P1 unified shutdown & controlled restart persistence.
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_boot_state (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      current_boot_id TEXT NOT NULL,
      prev_boot_id TEXT,
      started_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shutdown_batches (
      batch_seq INTEGER PRIMARY KEY AUTOINCREMENT,
      shutdown_id TEXT NOT NULL UNIQUE,
      boot_id TEXT NOT NULL,
      intent TEXT NOT NULL CHECK(intent IN ('quit','restart','update_install')),
      source TEXT NOT NULL,
      from_version TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('intent_persisted','draining','completed','degraded','failed_persist','aborted','consumed')),
      activated INTEGER NOT NULL DEFAULT 0 CHECK(activated IN (0, 1)),
      global_auto_resume INTEGER NOT NULL DEFAULT 0 CHECK(global_auto_resume IN (0, 1)),
      account_key TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shutdown_batch_items (
      shutdown_id TEXT NOT NULL REFERENCES shutdown_batches(shutdown_id) ON DELETE CASCADE,
      process_id TEXT NOT NULL,
      session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      generation_id TEXT NOT NULL,
      user_decision TEXT NOT NULL CHECK(user_decision IN ('approved','vetoed','ineligible','unconfirmed_after_prompt')),
      drain_status TEXT NOT NULL CHECK(drain_status IN ('pending','drained_with_proof','already_user_cancelled','drain_timeout','persist_failed','ineligible_after_verify')),
      has_durable_proof INTEGER NOT NULL DEFAULT 0,
      proof_detail_json TEXT,
      consume_status TEXT NOT NULL DEFAULT 'pending' CHECK(consume_status IN ('pending','consumed','skipped_vetoed','skipped_drain_timeout','skipped_version_unchanged','skipped_budget_exhausted','skipped_ineligible','failed')),
      consumed_at INTEGER,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(shutdown_id, process_id, session_id, generation_id)
    );
    CREATE INDEX IF NOT EXISTS idx_shutdown_batch_items_session ON shutdown_batch_items(session_id, generation_id);
  `);

  addColumnIfMissing(db, 'cron_tasks', 'validation_error TEXT');
  addColumnIfMissing(db, 'cron_tasks', 'next_run_at INTEGER');
  addColumnIfMissing(db, 'memory_audit_events', "scope TEXT NOT NULL DEFAULT 'global'");
  addColumnIfMissing(db, 'search_index_state', 'cursor_rowid INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'search_index_state', 'owner_pid INTEGER');
  addColumnIfMissing(db, 'search_index_state', 'lease_token TEXT');
  addColumnIfMissing(db, 'search_index_state', 'lease_expires_at INTEGER');
  db.prepare(`UPDATE memory_records
    SET importance = CASE
      WHEN importance <= 37 THEN 25
      WHEN importance <= 62 THEN 50
      WHEN importance <= 87 THEN 75
      ELSE 100
    END
    WHERE importance NOT IN (25, 50, 75, 100)`).run();
  dropLegacyExtraDirectoriesColumn(db);
  ensureCronExecutionContract(db);
  ensureCronOwnerColumns(db);
}

function dropLegacyExtraDirectoriesColumn(db: Database.Database): void {
  const columns = db.prepare('PRAGMA table_info(chat_sessions)').all() as Array<{ name: string }>;
  if (columns.some((column) => column.name === 'extra_directories')) {
    db.exec('ALTER TABLE chat_sessions DROP COLUMN extra_directories');
  }
}

function addColumnIfMissing(db: Database.Database, table: string, definition: string): void {
  const column = definition.split(/\s+/, 1)[0];
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes(`duplicate column name: ${column}`)) {
      throw error;
    }
  }
}

function ensureCronExecutionContract(db: Database.Database): void {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cron_executions'")
    .get() as { sql: string } | undefined;
  const columns = db.prepare('PRAGMA table_info(cron_executions)').all() as Array<{ name: string }>;
  const normalizedSql = table?.sql.replace(/\s+/g, '') ?? '';
  const expectedStatusCheck = "CHECK(statusIN('pending','running','succeeded','failed','skipped','interrupted','timeout'))";

  if (normalizedSql.includes(expectedStatusCheck) && columns.some((column) => column.name === 'skip_reason') && columns.some((column) => column.name === 'read_at')) {
    return;
  }

  const hasSkipReason = columns.some((column) => column.name === 'skip_reason');
  const hasReadAt = columns.some((column) => column.name === 'read_at');
  const skipReason = hasSkipReason ? 'skip_reason' : 'NULL';
  const rebuild = db.transaction(() => {
    db.exec(`
      DROP INDEX IF EXISTS idx_cron_exec_task;
      DROP INDEX IF EXISTS idx_cron_exec_started;
      DROP INDEX IF EXISTS idx_cron_exec_dedup;

      CREATE TABLE cron_executions_replacement (
        id TEXT PRIMARY KEY,
        cron_task_id TEXT NOT NULL,
        session_id TEXT,
        prompt TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running'
          CHECK(status IN ('pending','running','succeeded','failed','skipped','interrupted','timeout')),
        output TEXT,
        error TEXT,
        skip_reason TEXT,
        started_at TEXT NOT NULL DEFAULT (datetime('now')),
        completed_at TEXT,
        read_at TEXT,
        scheduled_fire_time INTEGER
      );

      INSERT INTO cron_executions_replacement (
        id, cron_task_id, session_id, prompt, status, output, error, skip_reason,
        started_at, completed_at, read_at, scheduled_fire_time
      )
      SELECT
        id,
        cron_task_id,
        session_id,
        prompt,
        CASE status
          WHEN 'completed' THEN 'succeeded'
          WHEN 'stopped' THEN 'interrupted'
          WHEN 'cancelled' THEN 'interrupted'
          WHEN 'orphaned' THEN 'interrupted'
          ELSE status
        END,
        output,
        error,
        ${skipReason},
        started_at,
        completed_at,
        ${hasReadAt ? 'read_at' : "datetime('now')"},
        scheduled_fire_time
      FROM cron_executions;

      DROP TABLE cron_executions;
      ALTER TABLE cron_executions_replacement RENAME TO cron_executions;
      CREATE INDEX idx_cron_exec_task ON cron_executions(cron_task_id);
      CREATE INDEX idx_cron_exec_started ON cron_executions(started_at DESC);
      CREATE UNIQUE INDEX idx_cron_exec_dedup ON cron_executions(cron_task_id, scheduled_fire_time);
    `);
  });

  rebuild();
}

const FTS_INDEX_NAME = 'session_messages';
const FTS_INDEX_VERSION = 1;
const FTS_REBUILD_BATCH_SIZE = 200;
const FTS_REBUILD_INITIAL_DELAY_MS = 250;
const FTS_REBUILD_BATCH_DELAY_MS = 16;
const FTS_REBUILD_LEASE_MS = 60_000;
const FTS_REBUILD_MAX_BUSY_RETRIES = 8;
const FTS_REBUILD_BUSY_BASE_DELAY_MS = 100;
const FTS_REBUILD_BUSY_MAX_DELAY_MS = 2_000;
const FTS_COVERAGE_MAX_ATTEMPTS = 3;

interface FtsStateRow {
  version: number;
  status: string;
  processed: number;
  total: number;
  cursor_rowid: number;
  owner_pid: number | null;
  lease_token: string | null;
  lease_expires_at: number | null;
  updated_at_age_ms: number | null;
}

interface ActiveFtsRebuild {
  db: Database.Database;
  leaseToken: string;
  timer: ReturnType<typeof setTimeout> | null;
  cancelled: boolean;
}

export interface FtsIntegrityOptions {
  batchSize?: number;
  initialDelayMs?: number;
  batchDelayMs?: number;
  leaseMs?: number;
  maxBusyRetries?: number;
  nowMs?: number;
  /** Runs after read-only coverage scan and before the short BEGIN IMMEDIATE claim transaction. */
  onBeforeClaim?: (attempt: number) => void;
}

const activeFtsRebuildsByPath = new Map<string, ActiveFtsRebuild>();
const activeFtsRebuildsByDb = new WeakMap<Database.Database, ActiveFtsRebuild>();

function getFtsRebuildKey(db: Database.Database): string | null {
  const dbName = db.name;
  if (!dbName || dbName === ':memory:') return null;
  try {
    return path.resolve(dbName);
  } catch {
    return dbName;
  }
}

function getActiveFtsRebuild(db: Database.Database): ActiveFtsRebuild | undefined {
  const key = getFtsRebuildKey(db);
  if (key !== null) return activeFtsRebuildsByPath.get(key);
  return activeFtsRebuildsByDb.get(db);
}

function setActiveFtsRebuild(db: Database.Database, handle: ActiveFtsRebuild): void {
  const key = getFtsRebuildKey(db);
  if (key !== null) {
    activeFtsRebuildsByPath.set(key, handle);
  } else {
    activeFtsRebuildsByDb.set(db, handle);
  }
}

function clearActiveFtsRebuild(db: Database.Database, handle: ActiveFtsRebuild): void {
  const key = getFtsRebuildKey(db);
  if (key !== null) {
    if (activeFtsRebuildsByPath.get(key) === handle) {
      activeFtsRebuildsByPath.delete(key);
    }
  } else if (activeFtsRebuildsByDb.get(db) === handle) {
    activeFtsRebuildsByDb.delete(db);
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

function isSqliteBusyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === 'string' && (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED'))) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /database is locked|database table is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(message);
}

function isFtsLeaseStale(state: FtsStateRow, nowMs: number, staleMs: number): boolean {
  if (state.status !== 'building') return true;
  if (state.lease_expires_at !== null && Number.isFinite(state.lease_expires_at)) {
    return state.lease_expires_at <= nowMs;
  }
  if (state.owner_pid !== null && Number.isInteger(state.owner_pid)) {
    return !isProcessAlive(state.owner_pid);
  }
  // Legacy row created before lease metadata existed.
  if (state.updated_at_age_ms !== null && Number.isFinite(state.updated_at_age_ms)) {
    return state.updated_at_age_ms >= staleMs;
  }
  return false;
}

function readFtsState(db: Database.Database): FtsStateRow | undefined {
  return db.prepare(`
    SELECT
      version,
      status,
      processed,
      total,
      cursor_rowid,
      owner_pid,
      lease_token,
      lease_expires_at,
      (strftime('%s', 'now') - strftime('%s', updated_at)) * 1000 AS updated_at_age_ms
    FROM search_index_state
    WHERE name = ?
  `).get(FTS_INDEX_NAME) as FtsStateRow | undefined;
}

export function abortFtsRebuild(db: Database.Database): void {
  const handle = getActiveFtsRebuild(db);
  if (!handle) return;
  handle.cancelled = true;
  if (handle.timer) {
    clearTimeout(handle.timer);
    handle.timer = null;
  }
  clearActiveFtsRebuild(db, handle);
  if (!db.open) return;
  try {
    db.prepare(`
      UPDATE search_index_state
      SET status = 'failed',
          error = 'database closed during rebuild',
          owner_pid = NULL,
          lease_token = NULL,
          lease_expires_at = NULL,
          updated_at = datetime('now')
      WHERE name = ? AND lease_token = ?
    `).run(FTS_INDEX_NAME, handle.leaseToken);
  } catch {
    // Best-effort release during close/shutdown; lease expiry remains as fallback.
  }
}

type FtsCoverageReport =
  | { kind: 'ok' }
  | { kind: 'missing_non_empty'; missingId: string }
  | { kind: 'duplicate_id'; duplicateId: string };

function inspectFtsCoverage(
  db: Database.Database,
  ftsCount: number,
): FtsCoverageReport {
  if (ftsCount === 0) {
    const rows = db.prepare('SELECT id, content FROM messages').iterate() as IterableIterator<{ id: string; content: string }>;
    for (const row of rows) {
      if (extractCleanText(row.content)) {
        return { kind: 'missing_non_empty', missingId: row.id };
      }
    }
    return { kind: 'ok' };
  }

  const indexedIds = new Set<string>();
  const ftsRows = db.prepare('SELECT message_id FROM message_texts').iterate() as IterableIterator<{ message_id: string }>;
  for (const row of ftsRows) {
    if (indexedIds.has(row.message_id)) {
      return { kind: 'duplicate_id', duplicateId: row.message_id };
    }
    indexedIds.add(row.message_id);
  }

  const unindexedIds: string[] = [];
  const msgRows = db.prepare('SELECT id FROM messages').iterate() as IterableIterator<{ id: string }>;
  for (const row of msgRows) {
    if (!indexedIds.has(row.id)) {
      unindexedIds.push(row.id);
    }
  }

  if (unindexedIds.length === 0) {
    return { kind: 'ok' };
  }

  const selectContent = db.prepare('SELECT content FROM messages WHERE id = ?');
  for (const id of unindexedIds) {
    const row = selectContent.get(id) as { content: string } | undefined;
    if (row && extractCleanText(row.content)) {
      return { kind: 'missing_non_empty', missingId: id };
    }
  }

  return { kind: 'ok' };
}

export function ensureFtsIntegrity(db: Database.Database, options: FtsIntegrityOptions = {}): boolean {
  if (getActiveFtsRebuild(db)) return false;

  const leaseMs = options.leaseMs ?? FTS_REBUILD_LEASE_MS;

  for (let attempt = 0; attempt < FTS_COVERAGE_MAX_ATTEMPTS; attempt += 1) {
    const nowMs = options.nowMs ?? Date.now();

    // Run counts, state read, and coverage scan inside a single DEFERRED read-only snapshot
    // so message_texts and messages share one consistent view without acquiring a write lock.
    const readSnapshot = db.transaction(() => {
      const snapMsgCount = (db.prepare('SELECT COUNT(*) AS cnt FROM messages').get() as { cnt: number }).cnt;
      const snapFtsCount = (db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt;
      const snapNullCount = (db.prepare('SELECT COUNT(*) AS cnt FROM message_texts WHERE clean_text IS NULL').get() as { cnt: number }).cnt;
      const snapExisting = readFtsState(db);

      const hasCorruptRows = snapNullCount > 0 || snapFtsCount > snapMsgCount;
      const isVersionMismatch = !snapExisting || snapExisting.version !== FTS_INDEX_VERSION;
      const isFailed = snapExisting?.status === 'failed';
      const isBuilding = snapExisting?.status === 'building';
      const isUnindexedEmptyFts = snapFtsCount === 0 && snapMsgCount > 0 && snapExisting?.total !== snapMsgCount;

      if (isBuilding && snapExisting && !isFtsLeaseStale(snapExisting, nowMs, leaseMs)) {
        return null;
      }

      let snapCoverage: FtsCoverageReport = { kind: 'ok' };
      const needsCoverageScan = !hasCorruptRows && !isVersionMismatch && !isFailed && !isBuilding && !isUnindexedEmptyFts;
      if (needsCoverageScan) {
        if (snapMsgCount === 0) return null;
        snapCoverage = inspectFtsCoverage(db, snapFtsCount);
        if (snapCoverage.kind === 'ok') {
          // Healthy 'ready' index: only messages with empty extractCleanText(content) are absent.
          return null;
        }
      }

      return {
        msgCount: snapMsgCount,
        ftsCount: snapFtsCount,
        nullContentCount: snapNullCount,
        existing: snapExisting,
        coverage: snapCoverage,
      };
    });
    const snapshot = readSnapshot.deferred();
    if (!snapshot) {
      return false;
    }
    const { msgCount, ftsCount, nullContentCount, existing, coverage } = snapshot;

    options.onBeforeClaim?.(attempt);

    // Re-verify state, lease, and the specific detected anomaly inside a short write transaction
    // so concurrent writes during the read-only scan cannot cause false rebuilds or clobber a live lease.
    const leaseToken = crypto.randomUUID();
    let claimed = false;
    let blockedByLiveLease = false;
    let claimTotal = msgCount;
    let claimFtsCount = ftsCount;
    let claimNullCount = nullContentCount;
    let claimStatus = existing?.status ?? 'missing';
    let takingOverStale = false;
    const missingNonEmpty = coverage.kind === 'missing_non_empty';
    const duplicateIds = coverage.kind === 'duplicate_id';

    const claimRebuild = db.transaction(() => {
      const currentNowMs = options.nowMs ?? Date.now();
      const currentState = readFtsState(db);
      const currentIsBuilding = currentState?.status === 'building';
      if (currentIsBuilding && currentState && !isFtsLeaseStale(currentState, currentNowMs, leaseMs)) {
        blockedByLiveLease = true;
        return;
      }

      const currentVersionMismatch = !currentState || currentState.version !== FTS_INDEX_VERSION;
      const currentFailed = currentState?.status === 'failed';
      const currentMsgCount = (db.prepare('SELECT COUNT(*) AS cnt FROM messages').get() as { cnt: number }).cnt;
      const currentFtsCount = (db.prepare('SELECT COUNT(*) AS cnt FROM message_texts').get() as { cnt: number }).cnt;
      const currentNullCount = (db.prepare('SELECT COUNT(*) AS cnt FROM message_texts WHERE clean_text IS NULL').get() as { cnt: number }).cnt;
      const currentHasCorruptRows = currentNullCount > 0 || currentFtsCount > currentMsgCount;
      const currentIsUnindexedEmptyFts = currentFtsCount === 0 && currentMsgCount > 0 && currentState?.total !== currentMsgCount;

      if (!currentHasCorruptRows && !currentVersionMismatch && !currentFailed && !currentIsBuilding && !currentIsUnindexedEmptyFts) {
        if (coverage.kind === 'missing_non_empty') {
          const msgRow = db.prepare('SELECT content FROM messages WHERE id = ?').get(coverage.missingId) as { content: string } | undefined;
          const ftsRow = db.prepare('SELECT 1 FROM message_texts WHERE message_id = ? LIMIT 1').get(coverage.missingId);
          if (!msgRow || ftsRow || !extractCleanText(msgRow.content)) {
            return;
          }
        } else if (coverage.kind === 'duplicate_id') {
          const dupCount = (db.prepare('SELECT COUNT(*) AS cnt FROM message_texts WHERE message_id = ?').get(coverage.duplicateId) as { cnt: number }).cnt;
          if (dupCount <= 1) {
            return;
          }
        } else {
          return;
        }
      }

      claimTotal = currentMsgCount;
      claimFtsCount = currentFtsCount;
      claimNullCount = currentNullCount;
      claimStatus = currentState?.status ?? 'missing';
      takingOverStale = Boolean(currentIsBuilding && currentState);
      const leaseExpiresAt = currentNowMs + leaseMs;

      db.prepare(`
        INSERT INTO search_index_state (
          name, version, status, processed, total, cursor_rowid, error,
          owner_pid, lease_token, lease_expires_at, updated_at
        )
        VALUES (?, ?, 'building', 0, ?, 0, NULL, ?, ?, ?, datetime('now'))
        ON CONFLICT(name) DO UPDATE SET
          version = excluded.version,
          status = 'building',
          processed = 0,
          total = excluded.total,
          cursor_rowid = 0,
          error = NULL,
          owner_pid = excluded.owner_pid,
          lease_token = excluded.lease_token,
          lease_expires_at = excluded.lease_expires_at,
          updated_at = datetime('now')
      `).run(FTS_INDEX_NAME, FTS_INDEX_VERSION, claimTotal, process.pid, leaseToken, leaseExpiresAt);
      claimed = true;
    });
    claimRebuild.immediate();

    if (blockedByLiveLease) {
      return false;
    }

    if (claimed) {
      diagnosticLog.warn('fts-index-rebuild-scheduled', {
        messages: claimTotal,
        indexedMessages: claimFtsCount,
        nullContent: claimNullCount,
        missingNonEmpty,
        duplicateIds,
        status: claimStatus,
        takingOverStale,
      });

      scheduleFtsRebuild(db, claimTotal, leaseToken, options);
      return true;
    }
    // The specific anomaly detected in the previous read-only snapshot was resolved concurrently;
    // release the write lock and perform a bounded rescan in case other rows remain missing.
  }

  return false;
}

function scheduleFtsRebuild(
  db: Database.Database,
  total: number,
  leaseToken: string,
  options: FtsIntegrityOptions,
): void {
  const batchSize = Math.max(1, options.batchSize ?? FTS_REBUILD_BATCH_SIZE);
  const initialDelayMs = Math.max(0, options.initialDelayMs ?? FTS_REBUILD_INITIAL_DELAY_MS);
  const batchDelayMs = Math.max(0, options.batchDelayMs ?? FTS_REBUILD_BATCH_DELAY_MS);
  const leaseMs = options.leaseMs ?? FTS_REBUILD_LEASE_MS;
  const maxBusyRetries = Math.max(0, options.maxBusyRetries ?? FTS_REBUILD_MAX_BUSY_RETRIES);

  const handle: ActiveFtsRebuild = {
    db,
    leaseToken,
    timer: null,
    cancelled: false,
  };
  setActiveFtsRebuild(db, handle);

  let tableInitialized = false;
  let lastRowid = 0;
  let processed = 0;
  let busyRetries = 0;

  const scheduleNext = (delayMs: number) => {
    if (handle.cancelled || !db.open) {
      clearActiveFtsRebuild(db, handle);
      return;
    }
    handle.timer = setTimeout(runBatch, delayMs);
    handle.timer.unref?.();
  };

  const ownsLease = (): boolean => {
    const row = db.prepare('SELECT lease_token FROM search_index_state WHERE name = ?')
      .get(FTS_INDEX_NAME) as { lease_token: string | null } | undefined;
    return row?.lease_token === leaseToken;
  };

  const failRebuild = (error: unknown) => {
    if (!db.open) return;
    try {
      const message = error instanceof Error ? error.message : String(error);
      const result = db.prepare(`
        UPDATE search_index_state
        SET status = 'failed',
            error = ?,
            owner_pid = NULL,
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = datetime('now')
        WHERE name = ? AND lease_token = ?
      `).run(message, FTS_INDEX_NAME, leaseToken);
      if (result.changes > 0) {
        diagnosticLog.warn('fts-index-rebuild-failed', { error: message });
      }
    } catch {
      // Ignore secondary failure while reporting original error.
    }
  };

  const runBatch = () => {
    handle.timer = null;
    if (handle.cancelled || !db.open) {
      clearActiveFtsRebuild(db, handle);
      return;
    }

    try {
      let nextRowid = lastRowid;
      let nextProcessed = processed;
      let hasMore = false;
      let lostLease = false;

      const executeBatch = db.transaction(() => {
        if (!ownsLease()) {
          lostLease = true;
          return;
        }
        if (!tableInitialized) {
          db.exec('DROP TABLE IF EXISTS message_texts_rebuild');
          db.exec(`CREATE VIRTUAL TABLE message_texts_rebuild USING fts5(
            message_id UNINDEXED,
            clean_text,
            session_id UNINDEXED,
            role UNINDEXED,
            created_at UNINDEXED,
            tokenize='unicode61'
          )`);
        }

        const rows = db.prepare(`
          SELECT rowid, id, session_id, role, content, created_at
          FROM messages
          WHERE rowid > ?
          ORDER BY rowid ASC
          LIMIT ?
        `).all(lastRowid, batchSize) as Array<{
          rowid: number; id: string; session_id: string; role: string; content: string; created_at: string;
        }>;

        const statement = db.prepare(
          'INSERT INTO message_texts_rebuild (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)',
        );
        for (const row of rows) {
          const cleanText = extractCleanText(row.content);
          if (cleanText) statement.run(row.id, cleanText, row.session_id, row.role, row.created_at);
          nextRowid = row.rowid;
          nextProcessed += 1;
        }

        hasMore = rows.length === batchSize;
        db.prepare(`
          UPDATE search_index_state
          SET processed = ?, total = ?, cursor_rowid = ?, lease_expires_at = ?, updated_at = datetime('now')
          WHERE name = ? AND lease_token = ?
        `).run(nextProcessed, Math.max(total, nextProcessed), nextRowid, Date.now() + leaseMs, FTS_INDEX_NAME, leaseToken);
      });
      executeBatch.immediate();

      if (lostLease) {
        clearActiveFtsRebuild(db, handle);
        return;
      }

      tableInitialized = true;
      lastRowid = nextRowid;
      processed = nextProcessed;
      busyRetries = 0;

      if (hasMore) {
        scheduleNext(batchDelayMs);
        return;
      }

      const finalize = db.transaction(() => {
        if (!ownsLease()) {
          lostLease = true;
          return;
        }
        // Catch messages committed after the final scanned row before switching.
        const lateRows = db.prepare(`
          SELECT id, session_id, role, content, created_at
          FROM messages WHERE rowid > ? ORDER BY rowid ASC
        `).all(lastRowid) as Array<{ id: string; session_id: string; role: string; content: string; created_at: string }>;
        const statement = db.prepare(
          'INSERT INTO message_texts_rebuild (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)',
        );
        for (const row of lateRows) {
          const cleanText = extractCleanText(row.content);
          if (cleanText) statement.run(row.id, cleanText, row.session_id, row.role, row.created_at);
        }
        const finalProcessed = processed + lateRows.length;
        const finalTotal = Math.max(total, finalProcessed);
        db.exec('DROP TABLE message_texts');
        db.exec('ALTER TABLE message_texts_rebuild RENAME TO message_texts');
        db.prepare(`
          UPDATE search_index_state
          SET status = 'ready',
              processed = ?,
              total = ?,
              cursor_rowid = 0,
              error = NULL,
              owner_pid = NULL,
              lease_token = NULL,
              lease_expires_at = NULL,
              updated_at = datetime('now')
          WHERE name = ? AND lease_token = ?
        `).run(finalProcessed, finalTotal, FTS_INDEX_NAME, leaseToken);
      });
      finalize.immediate();

      clearActiveFtsRebuild(db, handle);
      if (!lostLease) {
        diagnosticLog.info('fts-index-rebuilt', { rowsProcessed: processed });
      }
    } catch (error) {
      if (handle.cancelled || !db.open) {
        clearActiveFtsRebuild(db, handle);
        return;
      }
      if (isSqliteBusyError(error) && busyRetries < maxBusyRetries) {
        const delayMs = Math.min(FTS_REBUILD_BUSY_BASE_DELAY_MS * (2 ** busyRetries), FTS_REBUILD_BUSY_MAX_DELAY_MS);
        busyRetries += 1;
        scheduleNext(delayMs);
        return;
      }
      failRebuild(error);
      clearActiveFtsRebuild(db, handle);
    }
  };

  scheduleNext(initialDelayMs);
}
const diagnosticLog = createDiagnosticLogger({ source: 'server' });
