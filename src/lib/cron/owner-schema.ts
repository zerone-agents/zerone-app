import type Database from 'better-sqlite3';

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

/**
 * Owner-session Cron columns. Kept idempotent and outside the canonical table
 * rebuild so legacy execution contracts and existing index sets stay intact.
 */
export function ensureCronOwnerColumns(db: Database.Database): void {
  addColumnIfMissing(db, 'cron_tasks', 'owner_session_id TEXT');
  addColumnIfMissing(db, 'cron_tasks', 'owner_created_generation_id TEXT');
  addColumnIfMissing(db, 'cron_tasks', 'owner_account_id TEXT');
  addColumnIfMissing(db, 'cron_tasks', 'owner_workspace TEXT');
  addColumnIfMissing(db, 'cron_tasks', 'owner_pause_reason TEXT');
  addColumnIfMissing(db, 'cron_tasks', 'last_enqueued_fire_at INTEGER');
  addColumnIfMissing(db, 'cron_tasks', 'last_confirmed_fire_at INTEGER');
  addColumnIfMissing(db, 'cron_tasks', 'one_shot INTEGER NOT NULL DEFAULT 0');

  addColumnIfMissing(db, 'cron_executions', 'window_state TEXT');
  addColumnIfMissing(db, 'cron_executions', 'window_start_at INTEGER');
  addColumnIfMissing(db, 'cron_executions', 'window_end_at INTEGER');
  addColumnIfMissing(db, 'cron_executions', 'coalesced_count INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing(db, 'cron_executions', 'claim_epoch INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'cron_executions', 'generation_id TEXT');
  addColumnIfMissing(db, 'cron_executions', 'handoff_confirmed_at INTEGER');
  addColumnIfMissing(db, 'cron_executions', 'message_receipt TEXT');
  addColumnIfMissing(db, 'cron_executions', 'input_client_message_id TEXT');
  addColumnIfMissing(db, 'cron_executions', 'archived INTEGER NOT NULL DEFAULT 0');
}
