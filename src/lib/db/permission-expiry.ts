import type Database from 'better-sqlite3';

/**
 * Parse permission expiry timestamps explicitly. SQLite datetime() produces
 * 'YYYY-MM-DD HH:MM:SS' (UTC), while API/tests may store ISO with 'T'/'Z' or an
 * offset. Lexicographic comparison of these formats is invalid near/within the
 * same UTC day; always compare epoch millis.
 */
export function parsePermissionExpiresAt(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)) {
    return Date.parse(raw.replace(' ', 'T') + 'Z');
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)) {
    return Date.parse(raw + 'Z');
  }
  return Date.parse(raw);
}

export function hasPendingPermissionRequest(db: Database.Database, sessionId: string, now = Date.now()): boolean {
  const rows = db.prepare("SELECT expires_at FROM permission_requests WHERE session_id=? AND status='pending'")
    .all(sessionId) as Array<{ expires_at?: unknown }>;
  for (const row of rows) {
    if (row.expires_at === null || row.expires_at === undefined || row.expires_at === '') return true;
    const expiry = parsePermissionExpiresAt(row.expires_at);
    // Fail closed on unparseable expiry: still pending, not silently expired.
    if (expiry === null || Number.isNaN(expiry) || expiry > now) return true;
  }
  return false;
}
