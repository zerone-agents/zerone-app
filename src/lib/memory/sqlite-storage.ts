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
import { normalizeMemoryContent, weightedMemoryLength } from './length';
import { randomUUID } from 'node:crypto';
import { MEMORY_LIMIT } from './format';

export type PromotionSource = { workspaceId: string; recordId: string; revision: number };
export type PromotionOutcome =
  | { status: 'completed' | 'reassess' }
  | { status: 'rejected'; reason: string };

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
    this.commitChange(change);
  }

  private commitChange(change: MemoryStorageCommit): void {
    const db = getDb();
    db.transaction(() => {
      const backgroundWrites = new Set<string>();
      for (const event of change.appendAudit ?? []) {
        if (event.actor !== 'summary' && event.actor !== 'dreaming') continue;
        backgroundWrites.add(event.recordId);
        if (event.expectedRevision !== null) {
          const current = this.findRecord(event.recordId);
          if (!current || current.revision !== event.expectedRevision
            || current.scope !== event.scope || current.workspaceId !== event.workspaceId) {
            throw new Error('Background memory revision conflict');
          }
        }
      }
      for (const workspace of change.ensureWorkspaces ?? []) {
        db.prepare('INSERT OR IGNORE INTO memory_workspaces (id, canonical_path) VALUES (?, ?)').run(workspace.id, workspace.canonicalPath);
      }
      for (const recordId of change.deleteRecords ?? []) {
        db.prepare('DELETE FROM memory_record_texts WHERE record_id = ?').run(recordId);
        db.prepare('DELETE FROM memory_records WHERE id = ?').run(recordId);
      }
      for (const record of change.insertRecords ?? []) {
        if (backgroundWrites.has(record.id)) this.checkBackgroundContent(record);
        this.insertRecord(record);
      }
      for (const record of change.replaceRecords ?? []) {
        if (backgroundWrites.has(record.id)) this.checkBackgroundContent(record, true);
        this.replaceRecord(record);
      }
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
    }).immediate();
  }

  private promotionReceipt(source: PromotionSource) {
    return getDb().prepare(`SELECT target_id, target_revision FROM memory_promotion_receipts
      WHERE workspace_id = ? AND source_id = ? AND source_revision = ?`)
      .get(source.workspaceId, source.recordId, source.revision) as
      { target_id: string; target_revision: number } | undefined;
  }

  private findRecord(id: string): MemoryRecord | undefined {
    const row = getDb().prepare('SELECT * FROM memory_records WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row && recordFromRow(row);
  }

  commitPromotion(source: PromotionSource, content: string):
    { status: 'committed'; targetId: string } | Extract<PromotionOutcome, { status: 'rejected' }> {
    this.assertOpen('commitPromotion');
    const db = getDb();
    return db.transaction(() => {
      const receipt = this.promotionReceipt(source);
      if (receipt) {
        const target = this.findRecord(receipt.target_id);
        if (target?.scope === 'global' && target.status === 'active' && target.revision === receipt.target_revision) {
          return { status: 'committed', targetId: receipt.target_id } as const;
        }
        // This entry point requires fresh approval; automatic recovery only calls cleanup.
      }
      const current = this.findRecord(source.recordId);
      if (!current || current.scope !== 'workspace' || current.workspaceId !== source.workspaceId
        || current.status !== 'active' || current.revision !== source.revision) {
        return { status: 'rejected', reason: 'Workspace source changed' } as const;
      }
      const text = normalizeMemoryContent(content);
      if (!text || weightedMemoryLength(text) > 500) return { status: 'rejected', reason: 'Invalid promotion content' } as const;
      const globals = db.prepare("SELECT content FROM memory_records WHERE scope = 'global' AND status = 'active'")
        .all() as { content: string }[];
      if (globals.some((entry) => normalizeMemoryContent(entry.content) === text)) {
        return { status: 'rejected', reason: 'Duplicate global memory without a promotion receipt' } as const;
      }
      if (globals.reduce((sum, entry) => sum + weightedMemoryLength(entry.content), weightedMemoryLength(text)) > MEMORY_LIMIT) {
        return { status: 'rejected', reason: 'Global memory budget exceeded' } as const;
      }
      const now = new Date().toISOString();
      const target: MemoryRecord = {
        ...current, id: randomUUID(), workspaceId: null, scope: 'global',
        revision: 1, content: text, createdAt: now, updatedAt: now,
      };
      this.commitChange({ insertRecords: [target], appendAudit: [{
        id: randomUUID(), recordId: target.id, scope: 'global', workspaceId: null,
        operation: 'create', expectedRevision: null, committedRevision: target.revision,
        beforeContent: null, afterContent: text, actor: 'dreaming', committedAt: now,
      }] });
      db.prepare(`INSERT INTO memory_promotion_receipts VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(workspace_id, source_id, source_revision) DO UPDATE SET
          target_id = excluded.target_id, target_revision = excluded.target_revision`)
        .run(source.workspaceId, source.recordId, source.revision, target.id, target.revision);
      return { status: 'committed', targetId: target.id } as const;
    }).immediate();
  }

  cleanupPromotion(source: PromotionSource): PromotionOutcome {
    this.assertOpen('cleanupPromotion');
    return getDb().transaction(() => {
      const receipt = this.promotionReceipt(source);
      if (!receipt) return { status: 'rejected', reason: 'Missing promotion receipt' } as const;
      const current = this.findRecord(source.recordId);
      if (!current || current.status === 'deleted') return { status: 'completed' } as const;
      const target = this.findRecord(receipt.target_id);
      if (current.scope !== 'workspace' || current.workspaceId !== source.workspaceId
        || current.status !== 'active' || current.revision !== source.revision
        || target?.scope !== 'global' || target.status !== 'active' || target.revision !== receipt.target_revision) {
        return { status: 'reassess' } as const;
      }
      const now = new Date().toISOString();
      const revision = current.revision + 1;
      this.commitChange({
        replaceRecords: [{ ...current, status: 'deleted', revision, updatedAt: now, deletedAt: now }],
        appendAudit: [{
          id: randomUUID(), recordId: current.id, scope: current.scope, workspaceId: current.workspaceId,
          operation: 'delete', expectedRevision: current.revision, committedRevision: revision,
          beforeContent: current.content, afterContent: null, actor: 'dreaming', committedAt: now,
        }],
      });
      return { status: 'completed' } as const;
    }).immediate();
  }

  resumePromotions(): Array<PromotionOutcome & { workDir: string }> {
    this.assertOpen('resumePromotions');
    const pending = getDb().prepare(`SELECT p.workspace_id AS workspaceId, p.source_id AS recordId,
        p.source_revision AS revision, w.canonical_path AS workDir
      FROM memory_promotion_receipts p
      JOIN memory_records r ON r.id = p.source_id AND r.status = 'active'
      JOIN memory_workspaces w ON w.id = p.workspace_id`)
      .all() as Array<PromotionSource & { workDir: string }>;
    return pending.map(({ workDir, ...source }) => ({ workDir, ...this.cleanupPromotion(source) }));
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

  private checkBackgroundContent(record: MemoryRecord, replacing = false): void {
    if (record.status !== 'active') return;
    const db = getDb();
    if (replacing) {
      const previous = db.prepare('SELECT content FROM memory_records WHERE id = ?')
        .get(record.id) as { content: string } | undefined;
      if (previous?.content === record.content) return;
    }
    const content = normalizeMemoryContent(record.content);
    if (weightedMemoryLength(content) > 500) throw new Error('Background memory exceeds 500 weighted characters');
    const candidates = db.prepare(`SELECT content FROM memory_records
      WHERE scope = ? AND workspace_id IS ? AND status = 'active' AND id <> ?`)
      .all(record.scope, record.workspaceId, record.id) as { content: string }[];
    if (candidates.some((candidate) => normalizeMemoryContent(candidate.content) === content)) {
      throw new Error('Duplicate background memory in the destination scope');
    }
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
