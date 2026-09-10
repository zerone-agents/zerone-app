import type {
  MemoryAuditEvent,
  MemoryRecord,
  MemoryStorage,
  MemoryStorageAuditQuery,
  MemoryStorageCommit,
  MemoryStorageRecordQuery,
  MemoryWorkspace,
} from '@zerone-agent/agent-sdk';
import { getDb } from '@/lib/db';

function recordFromRow(row: Record<string, unknown>): MemoryRecord {
  return {
    id: String(row.id),
    scope: row.scope as MemoryRecord['scope'],
    workspaceId: row.workspace_id as string | null,
    content: String(row.content),
    importance: Number(row.importance) as MemoryRecord['importance'],
    status: row.status as MemoryRecord['status'],
    revision: Number(row.revision),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    deletedAt: row.deleted_at as string | null,
  };
}

function auditFromRow(row: Record<string, unknown>): MemoryAuditEvent {
  return {
    id: String(row.id),
    recordId: String(row.record_id),
    scope: row.scope as MemoryAuditEvent['scope'],
    workspaceId: row.workspace_id as string | null,
    operation: row.operation as MemoryAuditEvent['operation'],
    expectedRevision: row.expected_revision === null ? null : Number(row.expected_revision),
    committedRevision: Number(row.committed_revision),
    beforeContent: row.before_content as string | null,
    afterContent: row.after_content as string | null,
    actor: row.actor as MemoryAuditEvent['actor'],
    sessionId: row.session_id as string | undefined,
    sourceMessageId: row.source_message_id as string | undefined,
    reason: row.reason as string | undefined,
    committedAt: String(row.created_at),
  };
}

/** SQLite persistence owned by the App; all memory semantics remain in the SDK. */
export class SqliteMemoryStorage implements MemoryStorage {
  private opened = false;

  async open(): Promise<void> {
    getDb();
    this.opened = true;
  }

  async close(): Promise<void> {
    this.opened = false;
  }

  private assertOpen(method: string): void {
    if (!this.opened) throw new Error(`SqliteMemoryStorage.${method} requires open()`);
  }

  async ensureWorkspace(workspace: MemoryWorkspace): Promise<void> {
    this.assertOpen('ensureWorkspace');
    getDb().prepare('INSERT OR IGNORE INTO memory_workspaces (id, canonical_path) VALUES (?, ?)')
      .run(workspace.id, workspace.canonicalPath);
  }

  async *scanWorkspaces(): AsyncIterable<MemoryWorkspace> {
    this.assertOpen('scanWorkspaces');
    const rows = getDb().prepare('SELECT id, canonical_path FROM memory_workspaces ORDER BY rowid ASC').all() as Array<{ id: string; canonical_path: string }>;
    for (const row of rows) yield { id: row.id, canonicalPath: row.canonical_path };
  }

  async getRecord(recordId: string): Promise<MemoryRecord | null> {
    this.assertOpen('getRecord');
    const row = getDb().prepare('SELECT * FROM memory_records WHERE id = ?').get(recordId) as Record<string, unknown> | undefined;
    return row ? recordFromRow(row) : null;
  }

  async *scanRecords(query: MemoryStorageRecordQuery): AsyncIterable<MemoryRecord> {
    this.assertOpen('scanRecords');
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (query.scope !== undefined) { conditions.push('scope = ?'); values.push(query.scope); }
    if (query.workspaceId !== undefined) { conditions.push('workspace_id IS ?'); values.push(query.workspaceId); }
    if (query.statuses !== undefined) {
      if (query.statuses.length === 0) return;
      conditions.push(`status IN (${query.statuses.map(() => '?').join(', ')})`);
      values.push(...query.statuses);
    }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const rows = getDb().prepare(`SELECT * FROM memory_records${where} ORDER BY rowid ASC`).all(...values) as Record<string, unknown>[];
    for (const row of rows) yield recordFromRow(row);
  }

  async commit(change: MemoryStorageCommit): Promise<void> {
    this.assertOpen('commit');
    const db = getDb();
    db.transaction(() => {
      for (const workspace of change.ensureWorkspaces ?? []) {
        db.prepare('INSERT OR IGNORE INTO memory_workspaces (id, canonical_path) VALUES (?, ?)').run(workspace.id, workspace.canonicalPath);
      }
      for (const recordId of change.deleteRecords ?? []) {
        db.prepare('DELETE FROM memory_record_texts WHERE record_id = ?').run(recordId);
        db.prepare('DELETE FROM memory_records WHERE id = ?').run(recordId);
      }
      for (const record of change.insertRecords ?? []) this.insertRecord(record);
      for (const record of change.replaceRecords ?? []) this.replaceRecord(record);
      for (const recordId of change.redactAuditForRecords ?? []) {
        db.prepare('UPDATE memory_audit_events SET before_content = NULL, after_content = NULL WHERE record_id = ?').run(recordId);
      }
      for (const auditId of change.deleteAuditIds ?? []) {
        db.prepare('DELETE FROM memory_audit_events WHERE id = ?').run(auditId);
      }
      for (const event of change.appendAudit ?? []) {
        db.prepare(`INSERT INTO memory_audit_events
          (id, record_id, scope, operation, expected_revision, committed_revision, before_content, after_content,
           actor, session_id, workspace_id, source_message_id, reason, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(event.id, event.recordId, event.scope, event.operation, event.expectedRevision, event.committedRevision,
            event.beforeContent, event.afterContent, event.actor, event.sessionId ?? null, event.workspaceId,
            event.sourceMessageId ?? null, event.reason ?? null, event.committedAt);
      }
    })();
  }

  async *scanAudit(query: MemoryStorageAuditQuery): AsyncIterable<MemoryAuditEvent> {
    this.assertOpen('scanAudit');
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (query.recordId !== undefined) { conditions.push('record_id = ?'); values.push(query.recordId); }
    const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const limit = query.limit === undefined ? '' : ' LIMIT ?';
    if (query.limit !== undefined) values.push(query.limit);
    const rows = getDb().prepare(`SELECT * FROM memory_audit_events${where} ORDER BY rowid ASC${limit}`).all(...values) as Record<string, unknown>[];
    for (const row of rows) yield auditFromRow(row);
  }

  private insertRecord(record: MemoryRecord): void {
    const db = getDb();
    db.prepare(`INSERT INTO memory_records
      (id, scope, workspace_id, content, importance, status, revision, created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(record.id, record.scope, record.workspaceId, record.content, record.importance, record.status,
        record.revision, record.createdAt, record.updatedAt, record.deletedAt);
    this.syncSearchRecord(record);
  }

  private replaceRecord(record: MemoryRecord): void {
    getDb().prepare(`UPDATE memory_records SET scope = ?, workspace_id = ?, content = ?, importance = ?, status = ?,
      revision = ?, created_at = ?, updated_at = ?, deleted_at = ? WHERE id = ?`)
      .run(record.scope, record.workspaceId, record.content, record.importance, record.status,
        record.revision, record.createdAt, record.updatedAt, record.deletedAt, record.id);
    this.syncSearchRecord(record);
  }

  private syncSearchRecord(record: MemoryRecord): void {
    const db = getDb();
    db.prepare('DELETE FROM memory_record_texts WHERE record_id = ?').run(record.id);
    if (record.status !== 'deleted') {
      db.prepare('INSERT INTO memory_record_texts (record_id, content, scope, workspace_id) VALUES (?, ?, ?, ?)')
        .run(record.id, record.content, record.scope, record.workspaceId);
    }
  }
}
