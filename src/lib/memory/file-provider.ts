import { EventEmitter } from 'node:events';
import { getDb } from '../db';
import { readAppHistory } from '../session-store/app-history';
import { searchableText } from '../session-store/app-search';
import { assertSessionStoreReady } from '../session-store/cutover';
import type {
  MemoryEntry,
  MemorySearchResult,
  MemoryStats,
  MemoryTarget,
  SessionInfo,
  MessageInfo,
} from './types';
import { canonicalizeWorkspacePath, MemoryStore } from './store';
import { MEMORY_LIMIT, USER_LIMIT, WORKSPACE_MEMORY_LIMIT } from './format';
import { normalizeMemoryContent, totalWeightedMemoryLength } from './length';
import { formatMemoryRecordProjection } from './record-format';
import { defaultMemoryWorkspaceResolver } from '@zerone-agent/agent-sdk';
import { getMemoryService } from './service';

type MemoryFootprintSource = 'session' | 'summary' | 'dreaming';

function isFtsQuerySyntaxError(error: unknown): boolean {
  return error instanceof Error && /fts5.*(?:syntax|parser)|syntax error near/i.test(error.message);
}

export interface MemoryChangedEvent {
  agentName: string;
  target: MemoryTarget;
  action: 'add' | 'replace' | 'remove';
  summary: string;
}

export interface FileMemoryProviderOptions {
  footprintSource?: MemoryFootprintSource;
  events?: EventEmitter;
  sessionId?: string;
}

const GLOBAL_AGENT_NAME = 'global';

export class FileMemoryProvider {
  readonly events: EventEmitter;
  private workspaceDir?: string;
  private readonly footprintSource?: MemoryFootprintSource;
  private readonly sessionId?: string;
  private readonly store = new MemoryStore();

  constructor(_baseDir?: string, options?: FileMemoryProviderOptions) {
    this.footprintSource = options?.footprintSource;
    this.sessionId = options?.sessionId;
    this.events = options?.events ?? new EventEmitter();
  }

  setWorkspaceDir(workDir: string | undefined): void {
    this.workspaceDir = workDir;
  }

  getWorkspaceDir(): string | undefined {
    return this.workspaceDir;
  }

  async addGlobal(target: MemoryTarget, content: string): Promise<{ ok: boolean; message: string }> {
    if (target === 'workspace') return { ok: false, message: 'Workspace memory requires an associated workspace directory.' };
    return this.add(target, content);
  }

  async removeFromWorkspace(contents: string[]): Promise<number> {
    if (!this.workspaceDir) return 0;
    return this.removeWorkspaceContents(this.workspaceDir, contents);
  }

  async removeWorkspaceContents(workDir: string, contents: string[]): Promise<number> {
    const service = await getMemoryService();
    const workspace = await defaultMemoryWorkspaceResolver(workDir);
    await service.bind({ actor: this.actor(), workspace: workDir });
    const matches = (await service.admin.queryRecords({ scope: 'workspace', workspaceId: workspace.id, status: 'active' }))
      .filter((record) => contents.includes(record.content));
    for (const record of matches) {
      await service.admin.mutate(
        { type: 'delete', recordId: record.id, expectedRevision: record.revision },
        { actor: this.actor(), sessionId: this.sessionId, workspace: workDir },
      );
    }
    return matches.length;
  }

  async updateRecord(id: string, expectedRevision: number, content: string, importance?: number): Promise<{ ok: boolean; message: string }> {
    try {
      const service = await getMemoryService();
      const record = (await service.admin.queryRecords({})).find((candidate) => candidate.id === id);
      if (!record) return { ok: false, message: 'Memory record not found. Use MemorySearch to find the current record.' };
      const result = await service.admin.mutate(
        { type: 'update', recordId: id, expectedRevision, changes: { content, importance: importance as 25 | 50 | 75 | 100 | undefined } },
        { actor: this.actor(), sessionId: this.sessionId },
      );
      const updated = result.record!;
      return { ok: true, message: `Memory record updated. id=${updated.id} revision=${updated.revision} scope=${updated.scope}` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  searchMemory(query: string, limit = 10) {
    const workspaceId = this.workspaceDir ? this.store.ensureWorkspace(this.workspaceDir) : undefined;
    return this.store.search(query, workspaceId ? ['global', 'user', 'workspace'] : ['global', 'user'], workspaceId, limit);
  }

  async removeRecord(id: string, expectedRevision: number): Promise<{ ok: boolean; message: string }> {
    try {
      const service = await getMemoryService();
      const record = (await service.admin.queryRecords({})).find((candidate) => candidate.id === id);
      if (!record) return { ok: false, message: 'Memory record not found. Use MemorySearch to find the current record.' };
      const result = await service.admin.mutate(
        { type: 'delete', recordId: id, expectedRevision },
        { actor: this.actor(), sessionId: this.sessionId },
      );
      const removed = result.record!;
      return { ok: true, message: `Memory record removed. id=${removed.id}` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  getWorkspaceEntries(): MemoryEntry[] {
    if (!this.workspaceDir) return [];
    const workspaceId = this.store.ensureWorkspace(this.workspaceDir);
    return this.store.list('workspace', workspaceId).map((record) => ({
      id: record.id,
      target: 'memory' as MemoryTarget,
      agentName: GLOBAL_AGENT_NAME,
      content: record.content,
      importance: record.importance,
      revision: record.revision,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }));
  }

  renderWorkspaceSnapshot(): string {
    if (!this.workspaceDir) return '';
    return this.store.list('workspace', this.store.ensureWorkspace(this.workspaceDir)).map((record) => formatMemoryRecordProjection(
      record.content,
      record.importance,
      record.updatedAt,
    )).join('\n\n---\n\n');
  }

  getWorkspaceStats(): MemoryStats {
    if (!this.workspaceDir) return { used: 0, limit: 0, percentage: 0 };
    const records = this.store.list('workspace', this.store.ensureWorkspace(this.workspaceDir));
    const used = totalWeightedMemoryLength(records.map((record) => record.content));
    return { used, limit: WORKSPACE_MEMORY_LIMIT, percentage: Math.min(100, Math.round((used / WORKSPACE_MEMORY_LIMIT) * 100)) };
  }

  getAgentWorkspaceEntries(): Array<{ workDir: string; entries: MemoryEntry[] }> {
    const rows = getDb().prepare('SELECT id, canonical_path FROM memory_workspaces').all() as Array<{ id: string; canonical_path: string }>;
    return rows.map(({ id, canonical_path }) => ({
      workDir: canonical_path,
      entries: this.store.list('workspace', id).map((record) => ({
        id: record.id,
        target: 'workspace' as MemoryTarget,
        agentName: GLOBAL_AGENT_NAME,
        content: record.content,
        importance: record.importance,
        revision: record.revision,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      })),
    }));
  }

  async promoteWorkspaceEntries(contents: string[]): Promise<number> {
    let totalRemoved = 0;
    for (const { workDir } of this.getAgentWorkspaceEntries()) {
      totalRemoved += await this.removeWorkspaceContents(workDir, contents);
    }
    return totalRemoved;
  }

  async add(target: MemoryTarget, content: string, importance?: number): Promise<{ ok: boolean; message: string }> {
    content = normalizeMemoryContent(content);
    if (!content) return { ok: false, message: 'Memory content cannot be empty.' };
    try {
      const service = await getMemoryService();
      const workspaceId = target === 'workspace' && this.workspaceDir
        ? (await defaultMemoryWorkspaceResolver(this.workspaceDir)).id
        : undefined;
      if (target === 'workspace' && !workspaceId) return { ok: false, message: 'The current session has no associated workspace directory, so workspace memory is unavailable.' };
      if (target === 'workspace') await service.bind({ actor: this.actor(), workspace: this.workspaceDir });
      const result = await service.admin.mutate(
        {
          type: 'create', scope: this.toScope(target), workspaceId, content,
          importance: (importance ?? 50) as 25 | 50 | 75 | 100,
        },
        { actor: this.actor(), sessionId: this.sessionId, ...(this.workspaceDir ? { workspace: this.workspaceDir } : {}) },
      );
      const record = result.record!;
      return { ok: true, message: `Memory record added. id=${record.id} revision=${record.revision} scope=${record.scope}` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async addToWorkspace(workDir: string, content: string, importance?: number): Promise<{ ok: boolean; message: string }> {
    content = normalizeMemoryContent(content);
    if (!content) return { ok: false, message: 'Memory content cannot be empty.' };
    try {
      const service = await getMemoryService();
      const workspace = (await service.admin.queryWorkspaces()).find((candidate) => candidate.canonicalPath === canonicalizeWorkspacePath(workDir));
      if (!workspace) return { ok: false, message: 'The specified workspace does not exist, so workspace memory cannot be written.' };
      const result = await service.admin.mutate(
        { scope: 'workspace', type: 'create', workspaceId: workspace.id, content, importance: (importance ?? 50) as 25 | 50 | 75 | 100 },
        { actor: this.actor(), sessionId: this.sessionId, workspace: workDir },
      );
      const record = result.record!;
      return { ok: true, message: `Memory record added. id=${record.id} revision=${record.revision} scope=${record.scope}` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async replace(target: MemoryTarget, oldText: string, newText: string): Promise<{ ok: boolean; message: string }> {
    try {
      const record = this.findExact(target, oldText);
      if (!record) return { ok: false, message: 'No matching memory record found.' };
      this.store.update(record.id, record.revision, { content: newText }, this.context(record.workspaceId ?? undefined));
      return { ok: true, message: 'Memory record replaced.' };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async remove(target: MemoryTarget, text: string): Promise<{ ok: boolean; message: string }> {
    try {
      const record = this.findExact(target, text);
      if (!record) return { ok: false, message: 'No matching memory record found.' };
      this.store.delete(record.id, record.revision, this.context(record.workspaceId ?? undefined));
      return { ok: true, message: 'Memory record removed.' };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async getAll(target: MemoryTarget): Promise<MemoryEntry[]> {
    const workspaceId = target === 'workspace' && this.workspaceDir ? this.store.ensureWorkspace(this.workspaceDir) : undefined;
    if (target === 'workspace' && !workspaceId) return [];
    return this.store.list(this.toScope(target), workspaceId).map((record) => ({
      id: record.id,
      target,
      agentName: GLOBAL_AGENT_NAME,
      content: record.content,
      importance: record.importance,
      revision: record.revision,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }));
  }

  async getStats(target: MemoryTarget): Promise<MemoryStats> {
    const workspaceId = target === 'workspace' && this.workspaceDir ? this.store.ensureWorkspace(this.workspaceDir) : undefined;
    if (target === 'workspace' && !workspaceId) return { used: 0, limit: 0, percentage: 0 };
    const records = this.store.list(this.toScope(target), workspaceId);
    const used = totalWeightedMemoryLength(records.map((record) => record.content));
    const limit = target === 'memory' ? MEMORY_LIMIT : target === 'user' ? USER_LIMIT : WORKSPACE_MEMORY_LIMIT;
    const percentage = Math.min(100, Math.round((used / limit) * 100));
    return { used, limit, percentage };
  }

  async renderSnapshot(): Promise<string> {
    const workspaceId = this.workspaceDir ? this.store.ensureWorkspace(this.workspaceDir) : undefined;
    return this.store.renderSnapshot(workspaceId);
  }

  private toScope(target: MemoryTarget): 'global' | 'user' | 'workspace' {
    return target === 'memory' ? 'global' : target;
  }

  private actor(): 'session' | 'summary' | 'dreaming' {
    return this.footprintSource === 'summary' ? 'summary' : this.footprintSource === 'dreaming' ? 'dreaming' : 'session';
  }

  private context(workspaceId?: string) {
    return { actor: this.actor(), sessionId: this.sessionId, workspaceId };
  }

  private findExact(target: MemoryTarget, content: string) {
    const workspaceId = target === 'workspace' && this.workspaceDir ? this.store.ensureWorkspace(this.workspaceDir) : undefined;
    if (target === 'workspace' && !workspaceId) return undefined;
    return this.store.list(this.toScope(target), workspaceId).find((record) => record.content === normalizeMemoryContent(content));
  }

  async search(query: string, opts?: { limit?: number; offset?: number; dateFrom?: string; dateTo?: string }): Promise<MemorySearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) {
      throw new Error('Search query cannot be empty.');
    }
    try {
      const db = getDb();
      const conditions: string[] = [];
      const params: (string | number)[] = [];

      if (opts?.dateFrom) {
        conditions.push('created_at >= ?');
        params.push(opts.dateFrom);
      }
      if (opts?.dateTo) {
        conditions.push('created_at <= ?');
        params.push(opts.dateTo);
      }

      const limit = opts?.limit ?? 10;
      const offset = opts?.offset ?? 0;
      const search = (where: string, searchParams: (string | number)[], orderBy: string) => db.prepare(`
        SELECT message_id, clean_text AS content, session_id, role, created_at
        FROM message_texts
        WHERE ${where}${conditions.length ? ` AND ${conditions.join(' AND ')}` : ''}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?
      `).all(...searchParams, ...params, limit, offset) as Array<{
        message_id: string;
        content: string | null;
        session_id: string;
        role: string | null;
        created_at: string | null;
      }>;

      let rows: ReturnType<typeof search> = [];
      try {
        rows = search('message_texts MATCH ?', [trimmed], 'rank');
      } catch (error) {
        if (!isFtsQuerySyntaxError(error)) throw error;
      }
      if (!rows.length) {
        // Fall back for CJK fragments and natural-language punctuation such as
        // "1/3", which SQLite FTS5 otherwise treats as query syntax.
        rows = search('instr(clean_text, ?) > 0', [trimmed], 'created_at DESC, message_id ASC');
      }
      return rows.map((r) => ({
        messageId: r.message_id,
        content: r.content ?? '',
        sessionId: r.session_id,
        role: r.role ?? '',
        createdAt: r.created_at ?? '',
      }));
    } catch (err: unknown) {
      if (err instanceof Error && /fts5|syntax error|no such column|unable to find|parser/i.test(err.message)) {
        throw new Error(`Search syntax error: "${trimmed}" is not a valid search query. Use natural-language keywords such as "React" or "performance optimization".`);
      }
      throw err;
    }
  }

  async listSessions(opts?: { dateFrom?: string; dateTo?: string; limit?: number; offset?: number }): Promise<SessionInfo[]> {
    const db = getDb();
    let sql = `SELECT cs.id, cs.title, cs.model, cs.created_at AS created_at
      FROM chat_sessions cs
      WHERE cs.hidden = 0`;
    const params: (string | number)[] = [];

    if (opts?.dateFrom) {
      sql += ' AND cs.created_at >= ?';
      params.push(opts.dateFrom);
    }
    if (opts?.dateTo) {
      sql += ' AND cs.created_at <= ?';
      params.push(opts.dateTo);
    }

    sql += ' ORDER BY cs.updated_at DESC LIMIT ? OFFSET ?';
    params.push(opts?.limit ?? 10, opts?.offset ?? 0);

    const rows = db.prepare(sql).all(...params) as Array<{
      id: string;
      title: string;
      model: string;
      created_at: string;
    }>;
    return Promise.all(rows.map(async (r) => ({
      id: r.id,
      title: r.title,
      model: r.model || undefined,
      createdAt: r.created_at,
      messageCount: (await this.getMessages(r.id, { limit: Number.MAX_SAFE_INTEGER })).length,
    })));
  }

  async getLatestMessage(sessionId: string): Promise<MessageInfo | undefined> {
    const messages = await this.getMessages(sessionId, { limit: Number.MAX_SAFE_INTEGER });
    return messages.reduce<MessageInfo | undefined>((latest, message) =>
      !latest || Date.parse(message.createdAt) >= Date.parse(latest.createdAt) ? message : latest, undefined);
  }

  async getMessagesAfterTime(sessionId: string, afterTime: string): Promise<Array<{ role: string; content: string }>> {
    const after = Date.parse(afterTime);
    if (!Number.isFinite(after)) throw new RangeError('Invalid summary checkpoint');
    const messages = await this.getMessages(sessionId, { limit: Number.MAX_SAFE_INTEGER });
    return messages.filter(message => Date.parse(message.createdAt) > after)
      .map(message => ({ role: message.role, content: searchableText(message.content) }))
      .filter(message => message.content.trim().length > 0);
  }

  async getRecentMessages(limit: number): Promise<Array<{ role: string; content: string; created_at: string }>> {
    const db = getDb();
    assertSessionStoreReady(db);
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid recent-message limit');
    if (limit === 0) return [];
    const sessions = db.prepare("SELECT id FROM chat_sessions WHERE hidden=0 AND status='active' ORDER BY id").all() as Array<{ id: string }>;
    const messages: MessageInfo[] = [];
    for (const session of sessions) {
      messages.push(...await this.getMessages(session.id, { limit: Number.MAX_SAFE_INTEGER }));
    }
    return messages
      .map(message => ({ ...message, content: searchableText(message.content) }))
      .filter(message => message.content.trim().length > 0)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map(message => ({ role: message.role, content: message.content, created_at: message.createdAt }));
  }

  async getMessages(sessionId: string, opts?: { dateFrom?: string; dateTo?: string; limit?: number }): Promise<MessageInfo[]> {
    const history = await readAppHistory(getDb(), sessionId, { limit: Number.MAX_SAFE_INTEGER });
    return (history?.messages ?? [])
      .filter(message => (message.role === 'user' || message.role === 'assistant')
        && ('sources' in message)
        && (!opts?.dateFrom || message.created_at >= opts.dateFrom)
        && (!opts?.dateTo || message.created_at <= opts.dateTo))
      .slice(0, opts?.limit ?? 50)
      .map(message => ({
        id: message.id,
        role: message.role,
        content: message.content,
        createdAt: message.created_at,
      }));
  }
}
