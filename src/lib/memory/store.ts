import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '@/lib/db';
import { MEMORY_AUDIT_EVENT_LIMIT, MEMORY_LIMIT, USER_LIMIT, WORKSPACE_MEMORY_LIMIT } from './format';
import { scheduleMemoryProjection } from './projection';
import { isMemoryImportance } from './importance';
import { normalizeMemoryContent, totalWeightedMemoryLength, weightedMemoryLength } from './length';
import { formatMemoryRecordProjection } from './record-format';

export type MemoryScope = 'global' | 'user' | 'workspace';
export type MemoryStatus = 'active' | 'archived' | 'deleted';
export type MemoryActor = 'session' | 'summary' | 'dreaming' | 'ui';

export interface MemoryRecord {
  id: string;
  scope: MemoryScope;
  workspaceId: string | null;
  content: string;
  importance: number;
  status: MemoryStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface MemoryMutationContext {
  actor: MemoryActor;
  sessionId?: string;
  workspaceId?: string;
  sourceMessageId?: string;
  reason?: string;
}

export interface MemoryAuditEvent {
  id: string;
  recordId: string | null;
  scope: MemoryScope;
  operation: 'create' | 'update' | 'archive' | 'restore' | 'delete' | 'purge';
  expectedRevision: number | null;
  committedRevision: number | null;
  beforeContent: string | null;
  afterContent: string | null;
  actor: MemoryActor;
  sessionId: string | null;
  workspaceId: string | null;
  workspacePath: string | null;
  sourceMessageId: string | null;
  reason: string | null;
  createdAt: string;
}

export interface MemoryWorkspace {
  id: string;
  canonicalPath: string;
}

export class MemoryConflictError extends Error {
  constructor(readonly current: MemoryRecord) {
    super('Memory record was changed by another writer.');
  }
}

export function canonicalizeWorkspacePath(workDir: string): string {
  const resolved = path.resolve(workDir);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export function workspaceIdForPath(workDir: string): string {
  return crypto.createHash('sha256').update(canonicalizeWorkspacePath(workDir)).digest('hex');
}

function toRecord(row: Record<string, unknown>): MemoryRecord {
  return {
    id: String(row.id),
    scope: row.scope as MemoryScope,
    workspaceId: row.workspace_id as string | null,
    content: String(row.content),
    importance: Number(row.importance),
    status: row.status as MemoryStatus,
    revision: Number(row.revision),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    deletedAt: row.deleted_at as string | null,
  };
}

function isFtsQuerySyntaxError(error: unknown, query: string): boolean {
  if (!(error instanceof Error)) return false;
  if (/fts5.*(?:syntax|parser)|syntax error near/i.test(error.message)) return true;
  return query.includes('-') && /no such column/i.test(error.message);
}

export class MemoryStore {
  ensureWorkspace(workDir: string): string {
    const canonicalPath = canonicalizeWorkspacePath(workDir);
    if (canonicalPath === path.parse(canonicalPath).root) throw new Error('Filesystem roots cannot be memory workspaces.');
    const id = crypto.createHash('sha256').update(canonicalPath).digest('hex');
    getDb().prepare(
      'INSERT OR IGNORE INTO memory_workspaces (id, canonical_path) VALUES (?, ?)',
    ).run(id, canonicalPath);
    return id;
  }

  listWorkspaces(): MemoryWorkspace[] {
    const sessionPaths = getDb().prepare(`SELECT DISTINCT working_directory FROM chat_sessions
      WHERE working_directory != ''`).all() as Array<{ working_directory: string }>;
    for (const { working_directory } of sessionPaths) {
      if (canonicalizeWorkspacePath(working_directory) !== path.parse(working_directory).root) this.ensureWorkspace(working_directory);
    }
    return (getDb().prepare('SELECT id, canonical_path FROM memory_workspaces ORDER BY canonical_path ASC').all() as Array<{ id: string; canonical_path: string }>)
      .filter((workspace) => workspace.canonical_path !== path.parse(workspace.canonical_path).root)
      .map((workspace) => ({ id: workspace.id, canonicalPath: workspace.canonical_path }));
  }

  list(scope: MemoryScope, workspaceId?: string, status: MemoryStatus | 'all' = 'active'): MemoryRecord[] {
    const conditions = ['scope = ?'];
    const params: string[] = [scope];
    if (scope === 'workspace') {
      if (!workspaceId) throw new Error('workspaceId is required for workspace memory.');
      conditions.push('workspace_id = ?');
      params.push(workspaceId);
    }
    if (status !== 'all') {
      conditions.push('status = ?');
      params.push(status);
    }
    const rows = getDb().prepare(
      `SELECT * FROM memory_records WHERE ${conditions.join(' AND ')} ORDER BY importance DESC, updated_at DESC, id ASC`,
    ).all(...params) as Record<string, unknown>[];
    return rows.map(toRecord);
  }

  get(id: string): MemoryRecord | null {
    const row = getDb().prepare('SELECT * FROM memory_records WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? toRecord(row) : null;
  }

  create(input: { scope: MemoryScope; workspaceId?: string; content: string; importance?: number }, context: MemoryMutationContext): MemoryRecord {
    const content = normalizeMemoryContent(input.content);
    if (!content) throw new Error('Memory content cannot be empty.');
    if (input.scope === 'workspace' && !input.workspaceId) throw new Error('workspaceId is required for workspace memory.');
    if (input.scope !== 'workspace' && input.workspaceId) throw new Error('Only workspace memory can have workspaceId.');
    const id = crypto.randomUUID();
    const importance = input.importance ?? 50;
    if (!isMemoryImportance(importance)) throw new Error('importance must be one of: 25, 50, 75, 100.');
    if (weightedMemoryLength(content) > this.limitFor(input.scope)) throw new Error(`Memory content exceeds the ${this.limitFor(input.scope)} weighted-character scope budget.`);
    const db = getDb();
    db.transaction(() => {
      db.prepare(`INSERT INTO memory_records (id, scope, workspace_id, content, importance)
        VALUES (?, ?, ?, ?, ?)`).run(id, input.scope, input.workspaceId ?? null, content, importance);
      db.prepare('INSERT INTO memory_record_texts (record_id, content, scope, workspace_id) VALUES (?, ?, ?, ?)')
        .run(id, content, input.scope, input.workspaceId ?? null);
      this.audit(id, input.scope, 'create', null, 1, null, content, context);
      this.archiveForCapacity(input.scope, input.workspaceId, context);
    })();
    scheduleMemoryProjection();
    return this.get(id)!;
  }

  update(id: string, expectedRevision: number, patch: { content?: string; importance?: number; status?: Exclude<MemoryStatus, 'deleted'> }, context: MemoryMutationContext): MemoryRecord {
    const db = getDb();
    const result = db.transaction(() => {
      const current = this.requireCurrent(id, expectedRevision);
      if (current.status === 'deleted') throw new Error('Deleted memory records cannot be updated; purge them instead.');
      const content = patch.content === undefined ? current.content : normalizeMemoryContent(patch.content);
      if (!content) throw new Error('Memory content cannot be empty.');
      if (weightedMemoryLength(content) > this.limitFor(current.scope)) throw new Error(`Memory content exceeds the ${this.limitFor(current.scope)} weighted-character scope budget.`);
      const importance = patch.importance ?? current.importance;
      if (!isMemoryImportance(importance)) throw new Error('importance must be one of: 25, 50, 75, 100.');
      const status = patch.status ?? current.status;
      const revision = current.revision + 1;
      db.prepare(`UPDATE memory_records SET content = ?, importance = ?, status = ?, revision = ?, updated_at = datetime('now')
        WHERE id = ?`).run(content, importance, status, revision, id);
      if (content !== current.content) {
        db.prepare('DELETE FROM memory_record_texts WHERE record_id = ?').run(id);
        db.prepare('INSERT INTO memory_record_texts (record_id, content, scope, workspace_id) VALUES (?, ?, ?, ?)')
          .run(id, content, current.scope, current.workspaceId);
      }
      this.audit(id, current.scope, status === 'archived' ? 'archive' : status === 'active' && current.status === 'archived' ? 'restore' : 'update', current.revision, revision, current.content, content, context);
      this.archiveForCapacity(current.scope, current.workspaceId ?? undefined, context);
      return this.get(id)!;
    })();
    scheduleMemoryProjection();
    return result;
  }

  delete(id: string, expectedRevision: number, context: MemoryMutationContext): MemoryRecord {
    const db = getDb();
    const result = db.transaction(() => {
      const current = this.requireCurrent(id, expectedRevision);
      const revision = current.revision + 1;
      db.prepare(`UPDATE memory_records SET status = 'deleted', revision = ?, updated_at = datetime('now'), deleted_at = datetime('now') WHERE id = ?`).run(revision, id);
      this.audit(id, current.scope, 'delete', current.revision, revision, current.content, current.content, context);
      return this.get(id)!;
    })();
    scheduleMemoryProjection();
    return result;
  }

  purge(id: string, expectedRevision: number, context: MemoryMutationContext): void {
    const db = getDb();
    db.transaction(() => {
      const current = this.requireCurrent(id, expectedRevision);
      db.prepare('DELETE FROM memory_record_texts WHERE record_id = ?').run(id);
      db.prepare('DELETE FROM memory_records WHERE id = ?').run(id);
      db.prepare('UPDATE memory_audit_events SET before_content = NULL, after_content = NULL WHERE record_id = ?').run(id);
      this.audit(id, current.scope, 'purge', current.revision, null, null, null, context);
    })();
    scheduleMemoryProjection();
  }

  search(query: string, scopes: MemoryScope[], workspaceId?: string, limit = 10): MemoryRecord[] {
    const text = query.trim();
    if (!text) throw new Error('Search query cannot be empty.');
    if (scopes.length === 0) return [];
    const scopePlaceholders = scopes.map(() => '?').join(', ');
    const params: Array<string | number> = [text, ...scopes];
    let workspaceClause = '';
    if (workspaceId) {
      workspaceClause = ' AND (r.scope != \'workspace\' OR r.workspace_id = ?)';
      params.push(workspaceId);
    }
    params.push(limit);
    const db = getDb();
    let ftsRecords: MemoryRecord[] = [];
    try {
      const rows = db.prepare(`SELECT r.* FROM memory_record_texts t JOIN memory_records r ON r.id = t.record_id
        WHERE memory_record_texts MATCH ? AND r.scope IN (${scopePlaceholders}) AND r.status IN ('active', 'archived')${workspaceClause}
        ORDER BY rank LIMIT ?`).all(...params) as Record<string, unknown>[];
      ftsRecords = rows.map(toRecord);
    } catch (error) {
      if (!isFtsQuerySyntaxError(error, text)) throw error;
    }
    if (ftsRecords.length >= limit) return ftsRecords;

    // SQLite's default FTS tokenizer does not segment CJK text, so a query such
    // as "福特" cannot match a record containing "福特T型车". Preserve FTS ranking
    // when it finds results, then fill the remainder with literal substrings.
    const literalTerms = text.split(/\s+/).filter(Boolean);
    const fallbackConditions = [
      `scope IN (${scopePlaceholders})`,
      `status IN ('active', 'archived')`,
      `(${literalTerms.map(() => 'instr(lower(content), lower(?)) > 0').join(' OR ')})`,
    ];
    const fallbackParams: Array<string | number> = [...scopes];
    fallbackParams.push(...literalTerms);
    if (workspaceId) {
      fallbackConditions.push("(scope != 'workspace' OR workspace_id = ?)");
      fallbackParams.push(workspaceId);
    }
    fallbackParams.push(limit);
    const fallbackRows = db.prepare(`SELECT * FROM memory_records
      WHERE ${fallbackConditions.join(' AND ')}
      ORDER BY importance DESC, updated_at DESC, id ASC LIMIT ?`).all(...fallbackParams) as Record<string, unknown>[];
    const seen = new Set(ftsRecords.map((record) => record.id));
    return [...ftsRecords, ...fallbackRows.map(toRecord).filter((record) => !seen.has(record.id))].slice(0, limit);
  }

  listAudit(limit = 50, offset = 0): MemoryAuditEvent[] {
    const rows = getDb().prepare(`SELECT e.id, e.record_id, e.scope, e.operation, e.expected_revision, e.committed_revision,
      e.before_content, e.after_content, e.actor, e.session_id, e.workspace_id, w.canonical_path AS workspace_path,
      e.source_message_id, e.reason, e.created_at
      FROM memory_audit_events e
      LEFT JOIN memory_workspaces w ON w.id = e.workspace_id
      ORDER BY e.created_at DESC, e.rowid DESC LIMIT ? OFFSET ?`).all(limit, offset) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id), recordId: row.record_id as string | null,
      scope: row.scope as MemoryScope,
      operation: row.operation as MemoryAuditEvent['operation'],
      expectedRevision: row.expected_revision === null ? null : Number(row.expected_revision),
      committedRevision: row.committed_revision === null ? null : Number(row.committed_revision),
      beforeContent: row.before_content as string | null, afterContent: row.after_content as string | null,
      actor: row.actor as MemoryActor, sessionId: row.session_id as string | null,
      workspaceId: row.workspace_id as string | null, workspacePath: row.workspace_path as string | null,
      sourceMessageId: row.source_message_id as string | null,
      reason: row.reason as string | null, createdAt: String(row.created_at),
    }));
  }

  getAuditCursor(): number {
    const row = getDb().prepare('SELECT COALESCE(MAX(rowid), 0) AS cursor FROM memory_audit_events').get() as { cursor: number };
    return Number(row.cursor);
  }

  hasAuditAfter(cursor: number): boolean {
    const row = getDb().prepare('SELECT EXISTS(SELECT 1 FROM memory_audit_events WHERE rowid > ?) AS has_unread').get(cursor) as { has_unread: number };
    return row.has_unread === 1;
  }

  renderSnapshot(workspaceId?: string): string {
    const sections: Array<[MemoryScope, number, MemoryRecord[]]> = [
      ['global', MEMORY_LIMIT, this.list('global')],
      ['user', USER_LIMIT, this.list('user')],
    ];
    if (workspaceId) sections.push(['workspace', WORKSPACE_MEMORY_LIMIT, this.list('workspace', workspaceId)]);
    return sections.map(([scope, limit, records]) => {
      const selected: MemoryRecord[] = [];
      let used = 0;
      for (const record of records) {
        const recordLength = weightedMemoryLength(record.content);
        if (used + recordLength > limit) continue;
        selected.push(record);
        used += recordLength;
      }
      const content = selected.map((record) => formatMemoryRecordProjection(
        record.content,
        record.importance,
        record.updatedAt,
      )).join('\n\n---\n\n') || '(empty)';
      if (scope === 'global') return `<global_memory>\n${content}\n</global_memory>`;
      if (scope === 'user') return `<user_profile>\n${content}\n</user_profile>`;
      return `<workspace_memory>\n${content}\n</workspace_memory>`;
    }).join('\n');
  }

  private requireCurrent(id: string, expectedRevision: number): MemoryRecord {
    const current = this.get(id);
    if (!current) throw new Error('Memory record not found.');
    if (current.revision !== expectedRevision) throw new MemoryConflictError(current);
    return current;
  }

  private limitFor(scope: MemoryScope): number {
    return scope === 'global' ? MEMORY_LIMIT : scope === 'user' ? USER_LIMIT : WORKSPACE_MEMORY_LIMIT;
  }

  private archiveForCapacity(scope: MemoryScope, workspaceId: string | undefined, context: MemoryMutationContext): void {
    const records = this.list(scope, workspaceId);
    let used = totalWeightedMemoryLength(records.map((record) => record.content));
    const limit = this.limitFor(scope);
    if (used <= limit) return;
    const candidates = [...records].sort((a, b) => a.importance - b.importance || a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id));
    const db = getDb();
    for (const record of candidates) {
      if (used <= limit) break;
      const revision = record.revision + 1;
      db.prepare(`UPDATE memory_records SET status = 'archived', revision = ?, updated_at = datetime('now') WHERE id = ?`).run(revision, record.id);
      this.audit(record.id, record.scope, 'archive', record.revision, revision, record.content, record.content, context);
      used -= weightedMemoryLength(record.content);
    }
  }

  private audit(recordId: string | null, scope: MemoryScope, operation: string, expectedRevision: number | null, committedRevision: number | null, beforeContent: string | null, afterContent: string | null, context: MemoryMutationContext): void {
    const db = getDb();
    db.prepare(`INSERT INTO memory_audit_events
      (id, record_id, scope, operation, expected_revision, committed_revision, before_content, after_content, actor, session_id, workspace_id, source_message_id, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(crypto.randomUUID(), recordId, scope, operation, expectedRevision, committedRevision, beforeContent, afterContent, context.actor, context.sessionId ?? null, context.workspaceId ?? null, context.sourceMessageId ?? null, context.reason ?? null);
    db.prepare(`DELETE FROM memory_audit_events
      WHERE id NOT IN (
        SELECT id FROM memory_audit_events
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?
      )`).run(MEMORY_AUDIT_EVENT_LIMIT);
  }
}
