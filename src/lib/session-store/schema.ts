import type Database from 'better-sqlite3';
import { searchTextSql } from './search-text';

/** Installing/upgrading the schema never activates the new writer. */
export function installSessionStoreSchema(db: Database.Database): void {
  const legacySearch = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name IN ('sdk_history_search_insert','sdk_history_search_text_insert')").get();
  db.transaction(() => db.exec(`
    CREATE TABLE IF NOT EXISTS sdk_store_control (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      cutover_state TEXT NOT NULL DEFAULT 'legacy' CHECK (cutover_state IN ('legacy','preparing','active')),
      recycling_watermark INTEGER NOT NULL DEFAULT 0 CHECK (recycling_watermark >= 0),
      backup_path TEXT
    );
    INSERT OR IGNORE INTO sdk_store_control (id) VALUES (1);
    CREATE TABLE IF NOT EXISTS sdk_import_sources (
      app_session_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, manifest_path TEXT NOT NULL, manifest_sha256 TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sdk_activation_receipt (
      id INTEGER PRIMARY KEY CHECK (id=1), manifest_path TEXT NOT NULL, manifest_sha256 TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sdk_sessions (
      session_id TEXT PRIMARY KEY,
      app_scope_id TEXT NOT NULL,
      root_session_id TEXT NOT NULL,
      parent_session_id TEXT,
      parent_tool_use_id TEXT,
      metadata_json TEXT NOT NULL CHECK (json_valid(metadata_json)),
      current_branch_id TEXT,
      transcript_revision INTEGER CHECK (transcript_revision >= 0),
      todos_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(todos_json) AND json_type(todos_json) = 'array'),
      todos_updated_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      CHECK ((current_branch_id IS NULL) = (transcript_revision IS NULL)),
      CHECK (current_branch_id IS NULL OR length(current_branch_id) > 0),
      FOREIGN KEY (session_id, current_branch_id) REFERENCES sdk_branches(session_id, branch_id) DEFERRABLE INITIALLY DEFERRED
    );
    CREATE INDEX IF NOT EXISTS sdk_sessions_root ON sdk_sessions(root_session_id);
    CREATE INDEX IF NOT EXISTS sdk_sessions_parent ON sdk_sessions(parent_session_id);
    CREATE INDEX IF NOT EXISTS sdk_sessions_scope ON sdk_sessions(app_scope_id);
    CREATE TABLE IF NOT EXISTS sdk_message_records (
      record_id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('message','summary')),
      actor_json TEXT NOT NULL CHECK (json_valid(actor_json)),
      created_at TEXT NOT NULL,
      message_json TEXT NOT NULL CHECK (json_valid(message_json))
    );
    CREATE TABLE IF NOT EXISTS sdk_summary_records (
      record_id TEXT PRIMARY KEY REFERENCES sdk_message_records(record_id) ON DELETE CASCADE
    );
    CREATE TRIGGER IF NOT EXISTS sdk_records_immutable BEFORE UPDATE ON sdk_message_records
    BEGIN SELECT RAISE(ABORT, 'SDK message records are immutable'); END;
    CREATE VIRTUAL TABLE IF NOT EXISTS sdk_history_search USING fts5(record_id UNINDEXED, content);
    DROP TRIGGER IF EXISTS sdk_history_search_insert;
    DROP TRIGGER IF EXISTS sdk_history_search_text_insert;
    CREATE TRIGGER IF NOT EXISTS sdk_history_search_text_v2_insert AFTER INSERT ON sdk_message_records
    BEGIN INSERT INTO sdk_history_search(record_id,content) VALUES (new.record_id,${searchTextSql('new.message_json')}); END;
    ${legacySearch ? `DELETE FROM sdk_history_search; INSERT INTO sdk_history_search(record_id,content) SELECT record_id,${searchTextSql('message_json')} FROM sdk_message_records;` : ''}
    CREATE TRIGGER IF NOT EXISTS sdk_history_search_delete AFTER DELETE ON sdk_message_records
    BEGIN DELETE FROM sdk_history_search WHERE record_id=old.record_id; END;
    CREATE TABLE IF NOT EXISTS sdk_branches (
      session_id TEXT NOT NULL REFERENCES sdk_sessions(session_id),
      branch_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by_op_id TEXT,
      PRIMARY KEY (session_id, branch_id)
    );
    CREATE TABLE IF NOT EXISTS sdk_branch_records (
      session_id TEXT NOT NULL, branch_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
      record_id TEXT NOT NULL REFERENCES sdk_message_records(record_id),
      PRIMARY KEY (session_id, branch_id, ordinal), UNIQUE (session_id, branch_id, record_id),
      FOREIGN KEY (session_id, branch_id) REFERENCES sdk_branches(session_id, branch_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS sdk_branch_records_ref ON sdk_branch_records(record_id);
    CREATE TABLE IF NOT EXISTS sdk_branch_effective (
      session_id TEXT NOT NULL, branch_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
      record_id TEXT NOT NULL REFERENCES sdk_message_records(record_id), message_id TEXT NOT NULL,
      PRIMARY KEY (session_id, branch_id, ordinal), UNIQUE (session_id, branch_id, message_id),
      FOREIGN KEY (session_id, branch_id) REFERENCES sdk_branches(session_id, branch_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS sdk_branch_effective_ref ON sdk_branch_effective(record_id);
    CREATE TABLE IF NOT EXISTS sdk_context_segments (
      session_id TEXT NOT NULL, branch_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
      kind TEXT NOT NULL CHECK (kind IN ('records','summary')),
      summary_record_id TEXT REFERENCES sdk_message_records(record_id), covers_branch_id TEXT,
      PRIMARY KEY (session_id, branch_id, ordinal),
      CHECK ((kind = 'records' AND summary_record_id IS NULL AND covers_branch_id IS NULL)
        OR (kind = 'summary' AND summary_record_id IS NOT NULL AND covers_branch_id IS NOT NULL)),
      FOREIGN KEY (session_id, branch_id) REFERENCES sdk_branches(session_id, branch_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS sdk_context_summary_ref ON sdk_context_segments(summary_record_id);
    CREATE TABLE IF NOT EXISTS sdk_context_refs (
      session_id TEXT NOT NULL, branch_id TEXT NOT NULL, segment_ordinal INTEGER NOT NULL,
      ordinal INTEGER NOT NULL CHECK (ordinal >= 0), record_id TEXT NOT NULL REFERENCES sdk_message_records(record_id),
      PRIMARY KEY (session_id, branch_id, segment_ordinal, ordinal),
      FOREIGN KEY (session_id, branch_id, segment_ordinal) REFERENCES sdk_context_segments(session_id, branch_id, ordinal) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS sdk_context_refs_record ON sdk_context_refs(record_id);
    CREATE TABLE IF NOT EXISTS sdk_operation_receipts (
      commit_seq INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL, operation_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      receipt_json TEXT CHECK (receipt_json IS NULL OR json_valid(receipt_json)),
      committed_at INTEGER NOT NULL, recycled INTEGER NOT NULL DEFAULT 0 CHECK (recycled IN (0,1)),
      UNIQUE (session_id, operation_id), CHECK (recycled = 1 OR receipt_json IS NOT NULL)
    );
    CREATE TABLE IF NOT EXISTS sdk_operation_journal (
      operation_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      prepared_json TEXT CHECK (prepared_json IS NULL OR json_valid(prepared_json)),
      app_session_id TEXT, generation_id TEXT,
      state TEXT NOT NULL CHECK (state IN ('prepared','committed','handed-off','cancelled')),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sdk_root_leases (
      root_session_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL CHECK (epoch >= 0),
      owner_id TEXT, lease_token TEXT, expires_at_ms INTEGER,
      CHECK ((owner_id IS NULL AND lease_token IS NULL AND expires_at_ms IS NULL)
        OR (owner_id IS NOT NULL AND lease_token IS NOT NULL AND expires_at_ms IS NOT NULL))
    );
    CREATE TABLE IF NOT EXISTS sdk_fork_attempts (
      attempt_id TEXT PRIMARY KEY, operation_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      authorization_json TEXT NOT NULL CHECK (json_valid(authorization_json))
    );
    CREATE TABLE IF NOT EXISTS sdk_session_bindings (
      session_id TEXT PRIMARY KEY, app_session_id TEXT NOT NULL, root_session_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sdk_bindings_app ON sdk_session_bindings(app_session_id);
    CREATE TABLE IF NOT EXISTS sdk_system_scopes (
      scope_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sdk_deleted_scopes (
      app_scope_id TEXT PRIMARY KEY, started_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS session_input_recovery (
      app_session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      generation_id TEXT NOT NULL, client_message_id TEXT NOT NULL,
      content TEXT NOT NULL, has_attachments INTEGER NOT NULL, anchor_record_id TEXT,
      PRIMARY KEY (app_session_id, generation_id)
    );
    CREATE TABLE IF NOT EXISTS session_input_receipts (
      app_session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      generation_id TEXT NOT NULL, client_message_id TEXT NOT NULL,
      record_id TEXT NOT NULL, message_id TEXT NOT NULL,
      PRIMARY KEY (app_session_id, generation_id)
    );
    CREATE INDEX IF NOT EXISTS session_input_message ON session_input_receipts(app_session_id, message_id);
    CREATE TABLE IF NOT EXISTS session_runtime_events (
      id TEXT PRIMARY KEY, app_session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
      generation_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('error','compact-failed')),
      content TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sdk_background_generations (
      scope_id TEXT NOT NULL, generation_id TEXT NOT NULL,
      terminal_at INTEGER, settled_at INTEGER,
      PRIMARY KEY (scope_id,generation_id),
      CHECK (settled_at IS NULL OR terminal_at IS NOT NULL)
    );
    CREATE TABLE IF NOT EXISTS sdk_generation_operations (
      app_session_id TEXT NOT NULL, generation_id TEXT NOT NULL, operation_id TEXT NOT NULL,
      session_id TEXT NOT NULL, commit_seq INTEGER REFERENCES sdk_operation_receipts(commit_seq),
      state TEXT NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared','committed','handed-off','cancelled')),
      PRIMARY KEY (app_session_id, generation_id, operation_id)
    );
    CREATE TABLE IF NOT EXISTS sdk_generation_control (
      app_session_id TEXT NOT NULL, generation_id TEXT NOT NULL,
      sealed INTEGER NOT NULL DEFAULT 0 CHECK (sealed IN (0,1)),
      PRIMARY KEY (app_session_id,generation_id)
    );
    CREATE TABLE IF NOT EXISTS sdk_generation_producers (
      app_session_id TEXT NOT NULL, generation_id TEXT NOT NULL, producer_id TEXT NOT NULL,
      ended INTEGER NOT NULL DEFAULT 0 CHECK (ended IN (0,1)),
      PRIMARY KEY (app_session_id,generation_id,producer_id),
      FOREIGN KEY (app_session_id,generation_id) REFERENCES sdk_generation_control(app_session_id,generation_id)
    );
    CREATE TABLE IF NOT EXISTS sdk_generation_records (
      app_session_id TEXT NOT NULL, generation_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
      session_id TEXT NOT NULL, branch_id TEXT NOT NULL, record_id TEXT NOT NULL REFERENCES sdk_message_records(record_id),
      PRIMARY KEY (app_session_id, generation_id, ordinal)
    );
    CREATE INDEX IF NOT EXISTS sdk_generation_records_ref ON sdk_generation_records(record_id);
    CREATE TABLE IF NOT EXISTS sdk_imports (
      app_session_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, operation_id TEXT NOT NULL,
      manifest_hash TEXT NOT NULL, manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),
      state TEXT NOT NULL CHECK (state IN ('prepared','imported','already-exists-unknown','not-imported','deleted')),
      report_json TEXT CHECK (report_json IS NULL OR json_valid(report_json))
    );
    CREATE TABLE IF NOT EXISTS message_annotations (
      session_id TEXT NOT NULL, branch_id TEXT NOT NULL, message_id TEXT NOT NULL,
      record_id TEXT NOT NULL, block_id TEXT NOT NULL DEFAULT '',
      attributes_json TEXT NOT NULL CHECK (json_valid(attributes_json)),
      PRIMARY KEY (session_id, branch_id, message_id, record_id, block_id)
    );
  `))();
  migrateRuntimeEventAttempts(db);
}

/** Legacy generations stored only their first failed compact attempt. */
function migrateRuntimeEventAttempts(db: Database.Database): void {
  db.transaction(() => {
    const indexes = db.prepare("SELECT name FROM pragma_index_list('session_runtime_events') WHERE origin='u'").all() as { name: string }[];
    const hasLegacyUnique = indexes.some(index => {
      const columns = db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').pluck().all(index.name);
      return JSON.stringify(columns) === JSON.stringify(['app_session_id', 'generation_id', 'kind']);
    });
    if (hasLegacyUnique) {
      db.exec(`CREATE TABLE session_runtime_events_replacement (
        id TEXT PRIMARY KEY, app_session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
        generation_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('error','compact-failed')),
        content TEXT NOT NULL, created_at TEXT NOT NULL
      );
      INSERT INTO session_runtime_events_replacement (rowid,id,app_session_id,generation_id,kind,content,created_at)
        SELECT rowid,id,app_session_id,generation_id,kind,content,created_at FROM session_runtime_events;
      DROP TABLE session_runtime_events;
      ALTER TABLE session_runtime_events_replacement RENAME TO session_runtime_events;`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS session_runtime_events_generation
      ON session_runtime_events(app_session_id,generation_id,created_at)`);
  })();
}
