import path from 'path';
import fs from 'fs';
import os from 'os';
import { EventEmitter } from 'node:events';
import { lock } from 'proper-lockfile';
import { getDb } from '../db';
import { scanMemoryContent } from './security';
import { renderSnapshot, MEMORY_LIMIT, USER_LIMIT, WORKING_MEMORY_LIMIT } from './format';
import type {
  MemoryProvider,
  MemoryEntry,
  MemorySearchResult,
  MemoryStats,
  MemoryTarget,
  SessionInfo,
  MessageInfo,
  PromoteOptions,
} from '@zerone-agent/open-agent-sdk';

export interface MemoryChangedEvent {
  agentName: string;
  target: MemoryTarget;
  action: 'add' | 'replace' | 'remove' | 'promote';
  summary: string;
}

export class FileMemoryProvider implements MemoryProvider {
  readonly events = new EventEmitter();
  private baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir || path.join(os.homedir(), '.yione', 'memories');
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
      case 'working': return path.join(this.baseDir, agentName, 'WORKING.md');
      default:        return path.join(this.baseDir, agentName, 'MEMORY.md');
    }
  }

  private parseEntries(raw: string): string[] {
    return raw.split('\n').map(s => s.replace(/^[-*]\s*/, '').trim()).filter(Boolean);
  }

  private cleanContent(content: string, target: MemoryTarget): string {
    if (target !== 'working') return content;
    return content.replace(/[，,]\s*(记录时间|时间|日期)[：:]?\s*\d{4}[-\/]\d{1,2}[-\/]\d{1,2}\s*$/, '');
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
    content = this.cleanContent(content.trim(), target);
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
        const limit = target === 'memory' ? MEMORY_LIMIT : target === 'user' ? USER_LIMIT : WORKING_MEMORY_LIMIT;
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

  async replace(agentName: string, target: MemoryTarget, oldText: string, newText: string): Promise<{ ok: boolean; message: string }> {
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
    const content = this.readFile(agentName, target);
    const entries = content ? this.parseEntries(content) : [];
    const used = entries.join('').length;
    const limit = target === 'memory' ? MEMORY_LIMIT : target === 'user' ? USER_LIMIT : WORKING_MEMORY_LIMIT;
    const percentage = Math.min(100, Math.round((used / limit) * 100));
    return { used, limit, percentage };
  }

  async renderSnapshot(agentName: string): Promise<string> {
    const memoryContent = this.readFile(agentName, 'memory');
    const userContent = this.readFile(agentName, 'user');
    const workingContent = this.readFile(agentName, 'working');
    return renderSnapshot(agentName, memoryContent, userContent, workingContent);
  }

  async promoteToLongTerm(agentName: string, opts: PromoteOptions): Promise<{ ok: boolean; message: string }> {
    const content = opts.content?.trim();
    const oldText = opts.oldText?.trim();
    if (!content && !oldText) return { ok: false, message: '请提供 content（精确匹配）或 old_text（模糊匹配）来指定要晋升的条目。' };

    const fp = this.getFilePath(agentName, 'working');
    try {
      return await this.withFileLock(fp, async () => {
        const current = this.readFile(agentName, 'working');
        const entries = this.parseEntries(current);
        if (entries.length === 0) return { ok: false, message: '短期记忆为空，没有可晋升的条目。' };

        const idx = content
          ? entries.findIndex(e => e === content)
          : entries.findIndex(e => e.includes(oldText!));

        if (idx === -1) return { ok: false, message: '未在短期记忆中匹配到要晋升的条目。' };

        const promoted = entries[idx];

        const cleaned = promoted.replace(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]\s*/, '');

        const remaining = [...entries.slice(0, idx), ...entries.slice(idx + 1)];
        this.writeFile(agentName, 'working', this.serializeEntries(remaining));

        const addResult = await this.add(agentName, 'memory', cleaned);
        if (!addResult.ok) {
          this.writeFile(agentName, 'working', this.serializeEntries(entries));
          return addResult;
        }

        const summary = cleaned.length > 80 ? cleaned.slice(0, 80) + '…' : cleaned;
        this.events.emit('memory-changed', { agentName, target: 'memory', action: 'promote', summary });
        return { ok: true, message: `已晋升到长期记忆：${cleaned.slice(0, 80)}${cleaned.length > 80 ? '…' : ''}` };
      });
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ELOCKED') {
        return { ok: false, message: '记忆文件正被其他会话操作，请稍后重试。' };
      }
      throw err;
    }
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
