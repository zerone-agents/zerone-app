import type Database from 'better-sqlite3';
import { assertSessionStoreReady } from './cutover';
import { ensureSessionImported } from './legacy-import';
import { trackRuntimeCreation } from './lifecycle';
import { readSessionOrigin } from './origins';

export class SessionImportRequiredError extends Error {
  constructor(readonly appSessionId: string, readonly reason: string) {
    super(`Session import required: ${reason}`);
    this.name = 'SessionImportRequiredError';
  }
}

/** Admission precedes allocating a new root or reading SQL history. Never fallback. */
export async function prepareAppSessionAccess(db: Database.Database, appSessionId: string, options: { baseDir?: string } = {}): Promise<void> {
  assertSessionStoreReady(db);
  const row = db.prepare('SELECT sdk_session_id FROM chat_sessions WHERE id=?').get(appSessionId) as { sdk_session_id: string } | undefined;
  if (!row) throw new Error('Session not found');
  const source = readSessionOrigin(db, appSessionId);
  if (source?.deleted || db.prepare('SELECT 1 FROM sdk_deleted_scopes WHERE app_scope_id=?').get(appSessionId)) throw new Error('Session is being deleted');
  if (!source) throw new SessionImportRequiredError(appSessionId, 'missing source registration');
  if (source.origin === 'native') return;
  if (source.origin === 'imported') {
    const settled = db.prepare(`SELECT 1 FROM sdk_imports i JOIN sdk_operation_journal j ON j.operation_id=i.operation_id
      WHERE i.app_session_id=? AND i.state='imported' AND j.state='handed-off'`).get(appSessionId);
    if (settled) return;
  }
  // Even after atomic activation, finish any outstanding journal handoff first.
  if (!row.sdk_session_id) throw new SessionImportRequiredError(appSessionId, 'missing legacy SDK identity');
  const operation = await trackRuntimeCreation(async () => {
    const result = ensureSessionImported({ appSessionId, sessionId: row.sdk_session_id, rootSessionId: row.sdk_session_id }, { db, ...options });
    const completion = result.then(() => undefined, () => undefined);
    return { result, close: () => completion };
  });
  try {
    const result = await operation.result;
    if (result.status !== 'imported') throw new SessionImportRequiredError(appSessionId, result.status);
  } finally { await operation.close(); }
}
