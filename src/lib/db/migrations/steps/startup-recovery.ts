import type Database from 'better-sqlite3';
import type { MigrationStep } from '../types';

export const startupRecovery: MigrationStep = {
  name: 'startup-recovery',
  migrate(db: Database.Database) {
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
  },
};
