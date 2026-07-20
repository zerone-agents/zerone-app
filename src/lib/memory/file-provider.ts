import path from 'path';
import fs from 'fs';
import os from 'os';
import { EventEmitter } from 'node:events';
import { lock } from 'proper-lockfile';
import { getDb } from '../db';
import { scanMemoryContent } from './security';
import { renderSnapshot, MEMORY_LIMIT, USER_LIMIT } from './format';
import { WorkspaceMemoryProvider } from './workspace-provider';
import { createMemoryFootprint } from '@/lib/db/memory-footprints';
import type { MemoryFootprintSource } from '@/lib/db/memory-footprints';
import type {
  MemoryEntry,
  MemorySearchResult,
  MemoryStats,
  MemoryTarget,
  SessionInfo,
  MessageInfo,
} from './types';

export interface MemoryChangedEvent {
  agentName: string;
  target: MemoryTarget;
  action: 'add' | 'replace' | 'remove';
  summary: string;
}

export interface FileMemoryProviderOptions {
  footprintSource?: MemoryFootprintSource;
  events?: EventEmitter;
}

const GLOBAL_AGENT_NAME = 'global';

export class FileMemoryProvider {
  readonly events: EventEmitter;
  private baseDir: string;
  private workspaceDir?: string;
  private workspaceProvider: WorkspaceMemoryProvider;
  private readonly footprintSource?: MemoryFootprintSource;

  constructor(baseDir?: string, options?: FileMemoryProviderOptions) {
    this.baseDir = baseDir || path.join(os.homedir(), '.zerone', 'memories');
    this.footprintSource = options?.footprintSource;
    this.events = options?.events ?? new EventEmitter();
    this.workspaceProvider = new WorkspaceMemoryProvider({ footprintSource: this.footprintSource });
  }

  setWorkspaceDir(workDir: string | undefined): void {
    this.workspaceDir = workDir;
  }

  getWorkspaceDir(): string | undefined {
    return this.workspaceDir;
  }

  async addGlobal(target: MemoryTarget, content: string): Promise<{ ok: boolean; message: string }> {
    return this._addGlobal(target, content);
  }

  private async _addGlobal(target: MemoryTarget, content: string): Promise<{ ok: boolean; message: string }> {
    content = content.trim();
    if (!content) return { ok: false, message: '内容不能为空。' };

    const fp = this.getFilePath(target);
    try {
      return await this.withFileLock(fp, async () => {
        const current = this.readFile(target);
        const entries = current ? this.parseEntries(current) : [];

        const scanResult = scanMemoryContent(content, entries);
        if (!scanResult.safe) {
          return { ok: false, message: scanResult.reason! };
        }

        const newEntries = [...entries, content];
        let totalChars = newEntries.join('').length;
        const limit = target === 'memory' ? MEMORY_LIMIT : USER_LIMIT;
        let removedCount = 0;

        while (totalChars > limit && newEntries.length > 1) {
          newEntries.shift();
          totalChars = newEntries.join('').length;
          removedCount++;
        }

        if (totalChars > limit) {
          return { ok: false, message: `单条内容超过容量上限 (${limit} 字符)，无法添加。` };
        }

        const next = this.serializeEntries(newEntries);
        this.writeFile(target, next);

        const summary = content.length > 80 ? content.slice(0, 80) + '…' : content;
        this.events.emit('memory-changed', { agentName: GLOBAL_AGENT_NAME, target, action: 'add', summary });
        createMemoryFootprint({ target, action: 'add', content, source: this.footprintSource });

        if (removedCount > 0) {
          return { ok: true, message: `已添加到 ${target}。为腾出空间，自动移除了 ${removedCount} 条最旧的条目。` };
        }
        return { ok: true, message: `已添加到 ${target}。` };
      });
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ELOCKED') {
        return { ok: false, message: '记忆文件正被其他会话操作，请稍后重试。' };
      }
      throw err;
    }
  }

  async removeFromWorkspace(contents: string[]): Promise<number> {
    if (!this.workspaceDir) return 0;
    return this.workspaceProvider.removeByContents(this.workspaceDir, contents);
  }

  getWorkspaceEntries(): MemoryEntry[] {
    if (!this.workspaceDir) return [];
    return this.workspaceProvider.readAll(this.workspaceDir).map((content, i) => ({
      id: `global-workspace-${i}`,
      target: 'memory' as MemoryTarget,
      agentName: GLOBAL_AGENT_NAME,
      content,
      createdAt: '',
      updatedAt: '',
    }));
  }

  renderWorkspaceSnapshot(): string {
    if (!this.workspaceDir) return '';
    return this.workspaceProvider.renderAllSnapshot(this.workspaceDir);
  }

  getWorkspaceStats(): MemoryStats {
    if (!this.workspaceDir) return { used: 0, limit: 0, percentage: 0 };
    const stats = this.workspaceProvider.getStats(this.workspaceDir);
    return { used: stats.used, limit: stats.limit, percentage: stats.percentage };
  }

  getAgentWorkspaceEntries(): Array<{ workDir: string; entries: MemoryEntry[] }> {
    return this.workspaceProvider.findAgentWorkspaces().map(({ workDir, entries }) => ({
      workDir,
      entries: entries.map((content, i) => ({
        id: `global-workspace-${workDir}-${i}`,
        target: 'memory' as MemoryTarget,
        agentName: GLOBAL_AGENT_NAME,
        content,
        createdAt: '',
        updatedAt: '',
      })),
    }));
  }

  async promoteWorkspaceEntries(contents: string[]): Promise<number> {
    const workspaces = this.workspaceProvider.findAgentWorkspaces();
    let totalRemoved = 0;
    for (const { workDir } of workspaces) {
      const removed = await this.workspaceProvider.promoteEntries(workDir, contents);
      totalRemoved += removed;
    }
    return totalRemoved;
  }

  private async withFileLock<T>(fp: string, fn: () => Promise<T>): Promise<T> {
    const dir = path.dirname(fp);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const release = await lock(fp, { realpath: false, stale: 15000, retries: { retries: 5, minTimeout: 200, maxTimeout: 1000 } });
    try {
      return await fn();
    } finally {
      await release().catch(() => {});
    }
  }

  private getFilePath(target: MemoryTarget): string {
    switch (target) {
      case 'memory':  return path.join(this.baseDir, 'MEMORY.md');
      case 'user':    return path.join(this.baseDir, 'USER.md');
      default:        return path.join(this.baseDir, 'MEMORY.md');
    }
  }

  private parseEntries(raw: string): string[] {
    return raw
      .split('\n')
      .map((s) => s.replace(/^[-*]\s*/, '').trim())
      .filter((s) => s.length > 0 && !s.startsWith('#'));
  }

  private serializeEntries(entries: string[]): string {
    if (entries.length === 0) return '';
    return entries.map((e) => `- ${e}`).join('\n');
  }

  private readFile(target: MemoryTarget): string {
    const fp = this.getFilePath(target);
    if (!fs.existsSync(fp)) return '';
    return fs.readFileSync(fp, 'utf-8').trim();
  }

  private writeFile(target: MemoryTarget, content: string): void {
    const fp = this.getFilePath(target);
    const title = target === 'memory' ? '# Global Memory' : '# User Profile';
    if (!content.startsWith(title)) {
      content = title + '\n\n' + content;
    }
    fs.writeFileSync(fp, content, 'utf-8');
  }

  async add(target: MemoryTarget, content: string): Promise<{ ok: boolean; message: string }> {
    content = content.trim();
    if (!content) return { ok: false, message: '内容不能为空。' };

    if (target === 'workspace') {
      if (!this.workspaceDir) return { ok: false, message: '当前会话没有关联工作区目录，无法操作工作区记忆。' };
      return this.workspaceProvider.add(this.workspaceDir, GLOBAL_AGENT_NAME, content);
    }

    return this._addGlobal(target, content);
  }

  async replace(target: MemoryTarget, oldText: string, newText: string): Promise<{ ok: boolean; message: string }> {
    if (target === 'workspace') {
      if (!this.workspaceDir) return { ok: false, message: '当前会话没有关联工作区目录，无法操作工作区记忆。' };
      return this.workspaceProvider.replace(this.workspaceDir, GLOBAL_AGENT_NAME, oldText, newText);
    }

    const fp = this.getFilePath(target);
    try {
      return await this.withFileLock(fp, async () => {
        const current = this.readFile(target);
        if (!current.includes(oldText)) return { ok: false, message: '未找到匹配的条目。' };

        const next = current.replace(oldText, newText);
        this.writeFile(target, next);
        const summary = newText.length > 80 ? newText.slice(0, 80) + '…' : newText;
        this.events.emit('memory-changed', { agentName: GLOBAL_AGENT_NAME, target, action: 'replace', summary });
        createMemoryFootprint({ target, action: 'replace', content: newText, oldContent: oldText, source: this.footprintSource });
        return { ok: true, message: '已替换。' };
      });
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ELOCKED') {
        return { ok: false, message: '记忆文件正被其他会话操作，请稍后重试。' };
      }
      throw err;
    }
  }

  async remove(target: MemoryTarget, text: string): Promise<{ ok: boolean; message: string }> {
    if (target === 'workspace') {
      if (!this.workspaceDir) return { ok: false, message: '当前会话没有关联工作区目录，无法操作工作区记忆。' };
      return this.workspaceProvider.remove(this.workspaceDir, GLOBAL_AGENT_NAME, text);
    }

    const fp = this.getFilePath(target);
    try {
      return await this.withFileLock(fp, async () => {
        const current = this.readFile(target);
        const entries = this.parseEntries(current);
        const filtered = entries.filter((e) => !e.includes(text.trim()));
        if (filtered.length === entries.length) return { ok: false, message: '未找到匹配的条目。' };

        this.writeFile(target, this.serializeEntries(filtered));
        const summary = text.length > 80 ? text.slice(0, 80) + '…' : text;
        this.events.emit('memory-changed', { agentName: GLOBAL_AGENT_NAME, target, action: 'remove', summary });
        createMemoryFootprint({ target, action: 'remove', content: text, source: this.footprintSource });
        return { ok: true, message: '已删除。' };
      });
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ELOCKED') {
        return { ok: false, message: '记忆文件正被其他会话操作，请稍后重试。' };
      }
      throw err;
    }
  }

  async getAll(target: MemoryTarget): Promise<MemoryEntry[]> {
    if (target === 'workspace') {
      if (!this.workspaceDir) return [];
      return this.getWorkspaceEntries();
    }

    const content = this.readFile(target);
    const entries = content ? this.parseEntries(content) : [];
    return entries.map((text, i) => ({
      id: `global-${target}-${i}`,
      target,
      agentName: GLOBAL_AGENT_NAME,
      content: text,
      createdAt: '',
      updatedAt: '',
    }));
  }

  async getStats(target: MemoryTarget): Promise<MemoryStats> {
    if (target === 'workspace') {
      if (!this.workspaceDir) return { used: 0, limit: 0, percentage: 0 };
      return this.getWorkspaceStats();
    }

    const content = this.readFile(target);
    const entries = content ? this.parseEntries(content) : [];
    const used = entries.join('').length;
    const limit = target === 'memory' ? MEMORY_LIMIT : USER_LIMIT;
    const percentage = Math.min(100, Math.round((used / limit) * 100));
    return { used, limit, percentage };
  }

  async renderSnapshot(): Promise<string> {
    const memoryContent = this.readFile('memory');
    const userContent = this.readFile('user');
    const workspaceContent = this.workspaceDir
      ? this.workspaceProvider.renderAllSnapshot(this.workspaceDir)
      : undefined;
    return renderSnapshot(GLOBAL_AGENT_NAME, memoryContent, userContent, workspaceContent);
  }

  async search(query: string, opts?: { limit?: number; offset?: number; dateFrom?: string; dateTo?: string }): Promise<MemorySearchResult[]> {
    const trimmed = query.trim();
    if (!trimmed) {
      throw new Error('搜索关键词不能为空。');
    }
    try {
      const db = getDb();
      const conditions: string[] = ['message_texts MATCH ?'];
      const params: (string | number)[] = [trimmed];

      if (opts?.dateFrom) {
        conditions.push('created_at >= ?');
        params.push(opts.dateFrom);
      }
      if (opts?.dateTo) {
        conditions.push('created_at <= ?');
        params.push(opts.dateTo);
      }

      params.push(opts?.limit ?? 10, opts?.offset ?? 0);

      const rows = db.prepare(`
        SELECT message_id, clean_text AS content, session_id, role, created_at
        FROM message_texts
        WHERE ${conditions.join(' AND ')}
        ORDER BY rank
        LIMIT ? OFFSET ?
      `).all(...params) as Array<{
        message_id: string;
        content: string | null;
        session_id: string;
        role: string | null;
        created_at: string | null;
      }>;
      return rows.map((r) => ({
        messageId: r.message_id,
        content: r.content ?? '',
        sessionId: r.session_id,
        role: r.role ?? '',
        createdAt: r.created_at ?? '',
      }));
    } catch (err: unknown) {
      if (err instanceof Error && /fts5|syntax error|no such column|unable to find|parser/i.test(err.message)) {
        throw new Error(`搜索语法错误："${trimmed}" 不是有效的搜索词。请使用自然语言关键词搜索，如 "React" 或 "性能优化"。`);
      }
      throw err;
    }
  }

  async listSessions(opts?: { dateFrom?: string; dateTo?: string; limit?: number; offset?: number }): Promise<SessionInfo[]> {
    const db = getDb();
    let sql = `SELECT cs.id, cs.title, cs.model, cs.created_at AS created_at,
      (SELECT COUNT(*) FROM messages m WHERE m.session_id = cs.id) AS message_count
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
      message_count: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      model: r.model || undefined,
      createdAt: r.created_at,
      messageCount: r.message_count,
    }));
  }

  async getMessages(sessionId: string, opts?: { dateFrom?: string; dateTo?: string; limit?: number }): Promise<MessageInfo[]> {
    const db = getDb();
    let sql = 'SELECT id, role, content, created_at AS created_at FROM messages WHERE session_id = ?';
    const params: (string | number)[] = [sessionId];

    if (opts?.dateFrom) {
      sql += ' AND created_at >= ?';
      params.push(opts.dateFrom);
    }
    if (opts?.dateTo) {
      sql += ' AND created_at <= ?';
      params.push(opts.dateTo);
    }

    sql += ' ORDER BY created_at ASC LIMIT ?';
    params.push(opts?.limit ?? 50);

    const rows = db.prepare(sql).all(...params) as Array<{
      id: string;
      role: string;
      content: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      role: r.role,
      content: r.content,
      createdAt: r.created_at,
    }));
  }
}
