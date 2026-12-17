import type Database from 'better-sqlite3';
import { withSessionWrite } from '../../lib/session-store/origins';

/** Raw SQL fixtures must explicitly declare their new sessions, like createSession. */
export function registerNativeFixtureSessions(db: Database.Database): void {
  const ids = db.prepare('SELECT id FROM chat_sessions WHERE id NOT IN (SELECT app_session_id FROM sdk_session_origins)').pluck().all() as string[];
  withSessionWrite(db, changes => { for (const id of ids) changes.create(id, 'native'); });
}
