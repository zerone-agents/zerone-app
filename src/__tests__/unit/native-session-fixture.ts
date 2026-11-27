import type Database from 'better-sqlite3';
import { withSyncChanges } from '../../lib/sync/v2/changes';

/** Raw SQL fixtures must explicitly declare their new sessions, like createSession. */
export function registerNativeFixtureSessions(db: Database.Database): void {
  const ids = db.prepare('SELECT id FROM chat_sessions WHERE id NOT IN (SELECT app_session_id FROM cloud_sync_sessions)').pluck().all() as string[];
  withSyncChanges(db, changes => { for (const id of ids) changes.create(id, 'native'); });
}
