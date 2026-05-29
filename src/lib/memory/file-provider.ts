import path from 'path';
import fs from 'fs';
import os from 'os';
import { EventEmitter } from 'node:events';
import { lock } from 'proper-lockfile';
import { getDb } from '../db';
import { scanMemoryContent } from './security';
import { renderSnapshot, MEMORY_LIMIT, USER_LIMIT } from './format';
import { WorkspaceMemoryProvider } from './workspace-provider';
import type {
  MemoryProvider,
  MemoryEntry,
  MemorySearchResult,
  MemoryStats,
  MemoryTarget,
  SessionInfo,
  MessageInfo,
} from '@zerone-agent/open-agent-sdk';

export interface MemoryChangedEvent {
  agentName: string;
  target: MemoryTarget;
  action: 'add' | 'replace' | 'remove';
  summary: string;
}

export class FileMemoryProvider implements MemoryProvider {
  readonly events = new EventEmitter();
  private baseDir: string;
  private workspaceDir?: string;
  private workspaceProvider = new WorkspaceMemoryProvider();

  constructor(baseDir?: string) {
    this.baseDir = baseDir || path.join(os.homedir(), '.yione', 'memories');
    // 一次性迁移：将旧版 WORKING.md 合并到 MEMORY.md
    this.migrateWorkingMemory().catch(() => {});
  }

  setWorkspaceDir(workDir: string | undefined): void {
    this.workspaceDir = workDir;
  }

  async addGlobal(agentName: string, target: MemoryTarget, content: string): Promise<{ ok: boolean; message: string }> {
    return this._addGlobal(agentName, target, content);
  }

  private async _addGlobal(agentName: string, target: MemoryTarget, content: string): Promise<{ ok: boolean; message: string }> {
    content = content.trim();
    if (!content) return { ok: false, message: '内容不能为空。' };

    const fp = this.getFilePath(agentName, target);
    try {
      return await this.withFileLock(fp, async () => {
        const current = this.readFile(agentName, target);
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
        this.writeFile(agentName, target, next);

        const summary = content.length > 80 ? content.slice(0, 80) + '…' : content;
        this.events.emit('memory-changed', { agentName, target, action: 'add', summary });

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

  getWorkspaceEntries(agentName: string): MemoryEntry[] {
    if (!this.workspaceDir) return [];
    return this.workspaceProvider.readByAgent(this.workspaceDir, agentName).map((e, i) => ({
      id: `${agentName}-workspace-${i}`,
      target: 'memory' as MemoryTarget,
      agentName,
      content: e.content,
      createdAt: e.time,
      updatedAt: e.time,
    }));
  }

  getWorkspaceStats(): MemoryStats {
    if (!this.workspaceDir) return { used: 0, limit: 0, percentage: 0 };
    const stats = this.workspaceProvider.getStats(this.workspaceDir);
    return { used: stats.used, limit: stats.limit, percentage: stats.percentage };
  }

  getAgentWorkspaceEntries(agentName: string): Array<{ workDir: string; entries: MemoryEntry[] }> {
    return this.workspaceProvider.findAgentWorkspaces(agentName).map(({ workDir, entries }) => ({
      workDir,
      entries: entries.map((e, i) => ({
        id: `${agentName}-workspace-${workDir}-${i}`,
        target: 'memory' as MemoryTarget,
        agentName,
        content: e.content,
        createdAt: e.time,
        updatedAt: e.time,
      })),
    }));
  }

  async promoteWorkspaceEntries(agentName: string, contents: string[]): Promise<number> {
    const workspaces = this.workspaceProvider.findAgentWorkspaces(agentName);
    let totalRemoved = 0;
    for (const { workDir } of workspaces) {
      const removed = await this.workspaceProvider.promoteEntries(workDir, contents);
      totalRemoved += removed;
    }
    return totalRemoved;
  }

  private async migrateWorkingMemory(): Promise<void> {
    if (!fs.existsSync(this.baseDir)) return;
    const entries = fs.readdirSync(this.baseDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const workingPath = path.join(this.baseDir, entry.name, 'WORKING.md');
      if (!fs.existsSync(workingPath)) continue;
      try {
        const content = fs.readFileSync(workingPath, 'utf-8').trim();
        if (!content) {
          fs.unlinkSync(workingPath);
          continue;
        }
        const items = this.parseEntries(content);
        for (const item of items) {
          const cleaned = item.replace(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]\s*/, '');
          if (cleaned) {
            await this.add(entry.name, 'memory', cleaned);
          }
        }
        fs.unlinkSync(workingPath);
      } catch {
        // 忽略单个 agent 的迁移错误
      }
    }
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

  private getFilePath(agentName: string, target: MemoryTarget): string {
    switch (target) {
      case 'memory':  return path.join(this.baseDir, agentName, 'MEMORY.md');
      case 'user':    return path.join(this.baseDir, agentName, 'USER.md');
      default:        return path.join(this.baseDir, agentName, 'MEMORY.md');
    }
  }

  private parseEntries(raw: string): string[] {
    return raw.split('\n').map(s => s.replace(/^[-*]\s*/, '').trim()).filter(Boolean);
  }

  private serializeEntries(entries: string[]): string {
    if (entries.length === 0) return '';
    return entries.map(e => `- ${e}`).join('\n');
  }

  private readFile(agentName: string, target: MemoryTarget): string {
    const fp = this.getFilePath(agentName, target);
    if (!fs.existsSync(fp)) return '';
    return fs.readFileSync(fp, 'utf-8').trim();
  }

  private writeFile(agentName: string, target: MemoryTarget, content: string): void {
    const fp = this.getFilePath(agentName, target);
    fs.writeFileSync(fp, content, 'utf-8');
  }

  async add(agentName: string, target: MemoryTarget, content: string): Promise<{ ok: boolean; message: string }> {
    content = content.trim();
    if (!content) return { ok: false, message: '内容不能为空。' };

    if (target === 'memory' && this.workspaceDir) {
      return this.workspaceProvider.add(this.workspaceDir, agentName, content);
    }

    return this._addGlobal(agentName, target, content);
  }

  async replace(agentName: string, target: MemoryTarget, oldText: string, newText: string): Promise<{ ok: boolean; message: string }> {
    if (target === 'memory' && this.workspaceDir) {
      return this.workspaceProvider.replace(this.workspaceDir, agentName, oldText, newText);
    }

    const fp = this.getFilePath(agentName, target);
    try {
      return await this.withFileLock(fp, async () => {
        const current = this.readFile(agentName, target);
        if (!current.includes(oldText)) return { ok: false, message: '未找到匹配的条目。' };

        const next = current.replace(oldText, newText);
        this.writeFile(agentName, target, next);
        const summary = newText.length > 80 ? newText.slice(0, 80) + '…' : newText;
        this.events.emit('memory-changed', { agentName, target, action: 'replace', summary });
        return { ok: true, message: '已替换。' };
      });
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ELOCKED') {
        return { ok: false, message: '记忆文件正被其他会话操作，请稍后重试。' };
      }
      throw err;
    }
  }

  async remove(agentName: string, target: MemoryTarget, text: string): Promise<{ ok: boolean; message: string }> {
    if (target === 'memory' && this.workspaceDir) {
      return this.workspaceProvider.remove(this.workspaceDir, agentName, text);
    }

    const fp = this.getFilePath(agentName, target);
    try {
      return await this.withFileLock(fp, async () => {
        const current = this.readFile(agentName, target);
        const entries = this.parseEntries(current);
        const filtered = entries.filter(e => !e.includes(text.trim()));
        if (filtered.length === entries.length) return { ok: false, message: '未找到匹配的条目。' };

        this.writeFile(agentName, target, this.serializeEntries(filtered));
        const summary = text.length > 80 ? text.slice(0, 80) + '…' : text;
        this.events.emit('memory-changed', { agentName, target, action: 'remove', summary });
        return { ok: true, message: '已删除。' };
      });
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ELOCKED') {
        return { ok: false, message: '记忆文件正被其他会话操作，请稍后重试。' };
      }
      throw err;
    }
  }

  async getAll(agentName: string, target: MemoryTarget): Promise<MemoryEntry[]> {
    if (target === 'memory' && this.workspaceDir) {
      return this.getWorkspaceEntries(agentName);
    }

    const content = this.readFile(agentName, target);
    const entries = content ? this.parseEntries(content) : [];
    return entries.map((text, i) => ({
      id: `${agentName}-${target}-${i}`,
      target,
      agentName,
      content: text,
      createdAt: '',
      updatedAt: '',
    }));
  }

  async getStats(agentName: string, target: MemoryTarget): Promise<MemoryStats> {
    if (target === 'memory' && this.workspaceDir) {
      return this.getWorkspaceStats();
    }

    const content = this.readFile(agentName, target);
    const entries = content ? this.parseEntries(content) : [];
    const used = entries.join('').length;
    const limit = target === 'memory' ? MEMORY_LIMIT : USER_LIMIT;
    const percentage = Math.min(100, Math.round((used / limit) * 100));
    return { used, limit, percentage };
  }

  async renderSnapshot(agentName: string): Promise<string> {
    const memoryContent = this.readFile(agentName, 'memory');
    const userContent = this.readFile(agentName, 'user');
    const workspaceContent = this.workspaceDir
      ? this.workspaceProvider.renderAllSnapshot(this.workspaceDir)
      : undefined;
    return renderSnapshot(agentName, memoryContent, userContent, workspaceContent);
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
      return rows.map(r => ({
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
    return rows.map(r => ({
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
    return rows.map(r => ({
      id: r.id,
      role: r.role,
      content: r.content,
      createdAt: r.created_at,
    }));
  }
}
