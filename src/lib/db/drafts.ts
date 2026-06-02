import { getDb } from './connection';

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
