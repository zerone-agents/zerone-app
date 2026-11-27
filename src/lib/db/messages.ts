import { readCutoverState } from '../session-store/cutover';
import { withSyncChanges } from '../sync/v2/changes';
import { withSessionMetadata } from '../sync/v2/metadata';
import crypto from 'crypto';
import { getDb } from './connection';
import { extractCleanText } from './utils';
import type { Message, TokenUsage } from '@/types';
import { MESSAGE_PAGE_SIZE } from '@/lib/constants';

export function getMessages(
  sessionId: string,
  options?: { limit?: number; beforeRowId?: number },
): { messages: Message[]; hasMore: boolean } {
  const db = getDb();
  const limit = options?.limit ?? MESSAGE_PAGE_SIZE;
  const beforeRowId = options?.beforeRowId;

  let rows: Message[];
  if (beforeRowId) {
    rows = db.prepare(
      'SELECT *, rowid as _rowid FROM messages WHERE session_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT ?'
    ).all(sessionId, beforeRowId, limit + 1) as Message[];
  } else {
    rows = db.prepare(
      'SELECT *, rowid as _rowid FROM messages WHERE session_id = ? ORDER BY rowid DESC LIMIT ?'
    ).all(sessionId, limit + 1) as Message[];
  }

  const hasMore = rows.length > limit;
  if (hasMore) {
    rows = rows.slice(0, limit);
  }

  rows.reverse();

  for (const row of rows) {
    if (row.token_usage && typeof row.token_usage === 'string') {
      try {
        (row as unknown as Record<string, unknown>).token_usage = JSON.parse(row.token_usage);
      } catch {
        row.token_usage = null;
      }
    }
  }

  return { messages: rows, hasMore };
}

export function addMessage(
  sessionId: string,
  role: 'user' | 'assistant' | 'error',
  content: string,
  tokenUsage?: TokenUsage | null,
): Message {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const tokenUsageJson = tokenUsage ? JSON.stringify(tokenUsage) : null;

  const writeMessage = () => withSyncChanges(db, () => {
    db.prepare(
      'INSERT INTO messages (id, session_id, role, content, created_at, token_usage) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, sessionId, role, content, now, tokenUsageJson);

    const cleanText = extractCleanText(content);
    if (cleanText) {
      db.prepare(
        'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(id, cleanText, sessionId, role, now);
    }

    if (role === 'user' || role === 'assistant') {
      withSessionMetadata(db, sessionId, () => db.prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?').run(now, sessionId));
    }
  });

  writeMessage();

  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Message;
}

export function addErrorMessage(
  sessionId: string,
  content: string,
  generationId: string | number,
): Message {
  const db = getDb();
  const id = crypto
    .createHash('sha256')
    .update(`stream-error:${sessionId}:${generationId}`)
    .digest('hex')
    .slice(0, 32);
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  const writeMessage = db.transaction(() => {
    const result = db.prepare(
      "INSERT OR IGNORE INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, 'error', ?, ?)"
    ).run(id, sessionId, content, now);
    if (result.changes === 0) return;

    const cleanText = extractCleanText(content);
    if (cleanText) {
      db.prepare(
        "INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, 'error', ?)"
      ).run(id, cleanText, sessionId, now);
    }
  });

  writeMessage();
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Message;
}

export function addSystemNotice(sessionId: string, content: string): Message {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  db.prepare(
    'INSERT INTO messages (id, session_id, role, content, created_at, hidden) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, sessionId, 'user', content, now, 1);

  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Message;
}

/** Restore the task prompt for legacy cron sessions that were created without a user message. */
export function ensureCronPromptMessage(sessionId: string, prompt: string): void {
  const db = getDb();
  const existing = db.prepare(
    "SELECT 1 FROM messages WHERE session_id = ? AND role = 'user' AND hidden = 0 LIMIT 1"
  ).get(sessionId);
  if (existing) return;

  const firstMessage = db.prepare(
    'SELECT created_at FROM messages WHERE session_id = ? ORDER BY rowid ASC LIMIT 1'
  ).get(sessionId) as { created_at: string } | undefined;
  const id = crypto.randomBytes(16).toString('hex');
  const createdAt = firstMessage
    ? (db.prepare("SELECT datetime(?, '-1 second') AS value").get(firstMessage.created_at) as { value: string }).value
    : new Date().toISOString().replace('T', ' ').split('.')[0];

  const write = db.transaction(() => {
    db.prepare(
      'INSERT INTO messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(id, sessionId, 'user', prompt, createdAt);
    const cleanText = extractCleanText(prompt);
    if (cleanText) {
      db.prepare(
        'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(id, cleanText, sessionId, 'user', createdAt);
    }
  });
  write();
}

export function updateMessageContent(messageId: string, content: string): number {
  const db = getDb();
  const row = db.prepare('SELECT session_id, role, created_at FROM messages WHERE id = ?').get(messageId) as { session_id: string; role: string; created_at: string } | undefined;
  if (!row) return 0;
  const sync = db.transaction(() => {
    const result = db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, messageId);
    const cleanText = extractCleanText(content);
    db.prepare('DELETE FROM message_texts WHERE message_id = ?').run(messageId);
    if (cleanText) {
      db.prepare(
        'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(messageId, cleanText, row.session_id, row.role, row.created_at);
    }
    return result.changes;
  });
  return sync();
}

export function updateMessageFeedback(messageId: string, feedback: 'positive' | 'negative' | null): number {
  const db = getDb();
  const result = db.prepare('UPDATE messages SET feedback = ? WHERE id = ?').run(feedback, messageId);
  return result.changes;
}

export function updateLatestAssistantMessage(sessionId: string, content: string): number {
  const db = getDb();
  const latest = db.prepare(
    "SELECT id FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY created_at DESC LIMIT 1"
  ).get(sessionId) as { id: string } | undefined;
  if (!latest) return 0;
  const row = db.prepare('SELECT session_id, role, created_at FROM messages WHERE id = ?').get(latest.id) as { session_id: string; role: string; created_at: string };
  const sync = db.transaction(() => {
    const result = db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, latest.id);
    const cleanText = extractCleanText(content);
    db.prepare('DELETE FROM message_texts WHERE message_id = ?').run(latest.id);
    if (cleanText) {
      db.prepare(
        'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(latest.id, cleanText, row.session_id, row.role, row.created_at);
    }
    return result.changes;
  });
  return sync();
}

export function updateMessageBySessionAndHint(
  sessionId: string,
  content: string,
  rawRequestBlock?: string,
  promptHint?: string,
): { changes: number; messageId?: string } {
  const db = getDb();

  function syncUpdate(messageId: string): number {
    const row = db.prepare('SELECT session_id, role, created_at FROM messages WHERE id = ?').get(messageId) as { session_id: string; role: string; created_at: string };
    const sync = db.transaction(() => {
      const result = db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(content, messageId);
      const cleanText = extractCleanText(content);
      db.prepare('DELETE FROM message_texts WHERE message_id = ?').run(messageId);
      if (cleanText) {
        db.prepare(
          'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(messageId, cleanText, row.session_id, row.role, row.created_at);
      }
      return result.changes;
    });
    return sync();
  }

  if (rawRequestBlock) {
    const escaped = rawRequestBlock.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
    const row = db.prepare(
      "SELECT id FROM messages WHERE session_id = ? AND role = 'assistant' AND content LIKE ? ESCAPE '\\' AND content NOT LIKE '%image-gen-result%' ORDER BY created_at DESC LIMIT 1"
    ).get(sessionId, `%${escaped}%`) as { id: string } | undefined;
    if (row) {
      return { changes: syncUpdate(row.id), messageId: row.id };
    }
  }

  if (promptHint) {
    const row = db.prepare(
      "SELECT id FROM messages WHERE session_id = ? AND role = 'assistant' AND content LIKE '%image-gen-request%' AND content NOT LIKE '%image-gen-result%' AND content LIKE ? ORDER BY created_at DESC LIMIT 1"
    ).get(sessionId, `%${promptHint.slice(0, 60)}%`) as { id: string } | undefined;
    if (row) {
      return { changes: syncUpdate(row.id), messageId: row.id };
    }
  }

  return { changes: 0 };
}

export function getMessagesBySessionForSync(sessionId: string): Message[] {
  const db = getDb();
  const rows = db.prepare(
    'SELECT id, session_id, role, content, created_at, hidden, token_usage, feedback FROM messages WHERE session_id = ? ORDER BY created_at ASC'
  ).all(sessionId) as Message[];

  for (const row of rows) {
    if (row.token_usage && typeof row.token_usage === 'string') {
      try {
        (row as unknown as Record<string, unknown>).token_usage = JSON.parse(row.token_usage);
      } catch {
        row.token_usage = null;
      }
    }
  }

  return rows;
}

export function getLatestMessage(sessionId: string): { id: string; role: string; content: string; createdAt: string } | undefined {
  const db = getDb();
  const row = db.prepare(
    'SELECT id, role, content, created_at FROM messages WHERE session_id = ? ORDER BY created_at DESC LIMIT 1'
  ).get(sessionId) as { id: string; role: string; content: string; created_at: string } | undefined;
  if (!row) return undefined;
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    createdAt: row.created_at,
  };
}

export function getMessagesAfterTime(
  sessionId: string,
  afterTime: string,
  options?: { limit?: number },
): { messages: Message[]; hasMore: boolean } {
  const db = getDb();
  const limit = options?.limit ?? 500;
  const rows = db.prepare(
    'SELECT *, rowid as _rowid FROM messages WHERE session_id = ? AND created_at >= ? ORDER BY created_at ASC LIMIT ?'
  ).all(sessionId, afterTime, limit + 1) as Message[];

  const hasMore = rows.length > limit;
  const trimmed = hasMore ? rows.slice(0, limit) : rows;

  for (const row of trimmed) {
    if (row.token_usage && typeof row.token_usage === 'string') {
      try {
        (row as unknown as Record<string, unknown>).token_usage = JSON.parse(row.token_usage);
      } catch {
        row.token_usage = null;
      }
    }
  }

  return { messages: trimmed, hasMore };
}

export function getMessageCountAfter(sessionId: string, keepUpToRowid: number): number {
  const db = getDb();
  const row = db.prepare(
    'SELECT COUNT(*) as cnt FROM messages WHERE session_id = ? AND rowid > ?'
  ).get(sessionId, keepUpToRowid) as { cnt: number };
  return row.cnt;
}

export function clearSessionMessages(sessionId: string): void {
  const db = getDb();
  if (readCutoverState(db) !== 'legacy') throw new Error('Legacy message writes are disabled');
  return withSessionMetadata(db, sessionId, () => {
    db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);
    db.prepare('UPDATE chat_sessions SET sdk_session_id = ? WHERE id = ?').run('', sessionId);
  });
}

export function getMessageRowidsBySession(sessionId: string): Array<{ id: string; rowid: number; role: string }> {
  const db = getDb();
  return db.prepare(
    "SELECT id, rowid, role FROM messages WHERE session_id = ? AND role = 'user' ORDER BY rowid ASC"
  ).all(sessionId) as Array<{ id: string; rowid: number; role: string }>;
}

export function truncateMessagesAfter(sessionId: string, keepUpToRowid: number): number {
  const db = getDb();
  if (readCutoverState(db) !== 'legacy') throw new Error('Legacy message writes are disabled');
  return withSessionMetadata(db, sessionId, () => {
    const result = db.prepare(
      'DELETE FROM messages WHERE session_id = ? AND rowid > ?'
    ).run(sessionId, keepUpToRowid);
    db.prepare('UPDATE chat_sessions SET sdk_session_id = ? WHERE id = ?').run('', sessionId);
    return result.changes;
  });
}

export function updateMessageSdkId(messageId: string, sdkMessageId: string): void {
  const db = getDb();
  db.prepare('UPDATE messages SET sdk_message_id = ? WHERE id = ?').run(sdkMessageId, messageId);
}

export function truncateMessagesAfterPreservingSdkSession(sessionId: string, keepUpToRowid: number): number {
  const db = getDb();
  if (readCutoverState(db) !== 'legacy') throw new Error('Legacy message writes are disabled');
  const result = db.prepare(
    'DELETE FROM messages WHERE session_id = ? AND rowid > ?'
  ).run(sessionId, keepUpToRowid);
  return result.changes;
}

export function getMessageSdkIdByRowid(rowid: number): string | null {
  const db = getDb();
  const row = db.prepare('SELECT sdk_message_id FROM messages WHERE rowid = ?').get(rowid) as { sdk_message_id: string | null } | undefined;
  return row?.sdk_message_id ?? null;
}

export function getMessageSdkId(messageId: string): string | null {
  const db = getDb();
  const row = db.prepare('SELECT sdk_message_id FROM messages WHERE id = ?').get(messageId) as { sdk_message_id: string | null } | undefined;
  return row?.sdk_message_id ?? null;
}

export function copyMessagesToSession(
  fromSessionId: string,
  toSessionId: string,
  upToRowid: number,
): number {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const rows = db.prepare(
    'SELECT role, content, token_usage, sdk_message_id FROM messages WHERE session_id = ? AND rowid <= ? AND hidden = 0 ORDER BY rowid ASC'
  ).all(fromSessionId, upToRowid) as Array<{
    role: string;
    content: string;
    token_usage: string | null;
    sdk_message_id: string | null;
  }>;

  if (rows.length === 0) return 0;

  const insert = db.prepare(
    'INSERT INTO messages (id, session_id, role, content, created_at, token_usage, sdk_message_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  const insertFts = db.prepare(
    'INSERT INTO message_texts (message_id, clean_text, session_id, role, created_at) VALUES (?, ?, ?, ?, ?)'
  );

  const copyAll = db.transaction(() => {
    for (const row of rows) {
      const newId = crypto.randomBytes(16).toString('hex');
      insert.run(newId, toSessionId, row.role, row.content, now, row.token_usage, row.sdk_message_id);
      const cleanText = extractCleanText(row.content);
      if (cleanText) {
        insertFts.run(newId, cleanText, toSessionId, row.role, now);
      }
    }
  });

  copyAll();
  return rows.length;
}
