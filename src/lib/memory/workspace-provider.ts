import path from 'path';
import fs from 'fs';
import { EventEmitter } from 'node:events';
import { lock } from 'proper-lockfile';
import { scanMemoryContent } from './security';
import { WORKSPACE_MEMORY_LIMIT } from './format';
import { getWorkspaceMemoryPath, getWorkspaceMemoryDir } from '@/lib/memory-scanner';
import { createMemoryFootprint } from '@/lib/db/memory-footprints';
import type { MemoryFootprintSource } from '@/lib/db/memory-footprints';

export interface WorkspaceMemoryChangedEvent {
  agentName: string;
  action: 'add' | 'replace' | 'remove';
  summary: string;
}

function parseEntries(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.replace(/^[-*]\s*/, '').trim())
    .filter((s) => s.length > 0 && !s.startsWith('#'));
}

function serializeEntries(entries: string[]): string {
  if (entries.length === 0) return '';
  return '# Workspace Memory\n\n' + entries.map((e) => `- ${e}`).join('\n') + '\n';
}

export interface WorkspaceMemoryProviderOptions {
  footprintSource?: MemoryFootprintSource;
}

export class WorkspaceMemoryProvider {
  readonly events = new EventEmitter();
  private readonly footprintSource?: MemoryFootprintSource;

  constructor(options?: WorkspaceMemoryProviderOptions) {
    this.footprintSource = options?.footprintSource;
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

  private readEntries(workDir: string): string[] {
    const fp = getWorkspaceMemoryPath(workDir);
    if (!fs.existsSync(fp)) return [];
    return parseEntries(fs.readFileSync(fp, 'utf-8'));
  }

  private writeEntries(workDir: string, entries: string[]): void {
    const fp = getWorkspaceMemoryPath(workDir);
    const dir = path.dirname(fp);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fp, serializeEntries(entries), 'utf-8');
  }

  private enforceLimit(entries: string[]): string[] {
    const result = [...entries];
    let total = result.reduce((sum, e) => sum + e.length, 0);
    while (total > WORKSPACE_MEMORY_LIMIT && result.length > 1) {
      const dropped = result.shift()!;
      total -= dropped.length;
    }
    if (total > WORKSPACE_MEMORY_LIMIT && result.length === 1) {
      return [];
    }
    return result;
  }

  async add(workDir: string, _agentId: string, content: string): Promise<{ ok: boolean; message: string }> {
    content = content.trim();
    if (!content) return { ok: false, message: '内容不能为空。' };

    const fp = getWorkspaceMemoryPath(workDir);
    try {
      return await this.withFileLock(fp, async () => {
        const entries = this.readEntries(workDir);

        const scanResult = scanMemoryContent(content, entries);
        if (!scanResult.safe) {
          return { ok: false, message: scanResult.reason! };
        }

        entries.push(content);

        const trimmed = this.enforceLimit(entries);
        const removedCount = entries.length - trimmed.length;
        this.writeEntries(workDir, trimmed);

        const summary = content.length > 80 ? content.slice(0, 80) + '…' : content;
        this.events.emit('memory-changed', { agentName: 'global', action: 'add', summary });
        createMemoryFootprint({ target: 'workspace', action: 'add', content, workspacePath: workDir, source: this.footprintSource });

        if (removedCount > 0) {
          return { ok: true, message: `已添加到工作区记忆。为腾出空间，自动移除了 ${removedCount} 条最旧的条目。` };
        }
        return { ok: true, message: '已添加到工作区记忆。' };
      });
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ELOCKED') {
        return { ok: false, message: '工作区记忆文件正被其他会话操作，请稍后重试。' };
      }
      throw err;
    }
  }

  async replace(workDir: string, _agentId: string, oldText: string, newText: string): Promise<{ ok: boolean; message: string }> {
    const fp = getWorkspaceMemoryPath(workDir);
    try {
      return await this.withFileLock(fp, async () => {
        const entries = this.readEntries(workDir);
        const targetIndex = entries.findIndex((e) => e.includes(oldText.trim()));
        if (targetIndex === -1) return { ok: false, message: '未找到匹配的条目。' };

        entries[targetIndex] = newText;

        this.writeEntries(workDir, entries);
        const summary = newText.length > 80 ? newText.slice(0, 80) + '…' : newText;
        this.events.emit('memory-changed', { agentName: 'global', action: 'replace', summary });
        createMemoryFootprint({ target: 'workspace', action: 'replace', content: newText, oldContent: oldText, workspacePath: workDir, source: this.footprintSource });
        return { ok: true, message: '已替换。' };
      });
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ELOCKED') {
        return { ok: false, message: '工作区记忆文件正被其他会话操作，请稍后重试。' };
      }
      throw err;
    }
  }

  async remove(workDir: string, _agentId: string, text: string): Promise<{ ok: boolean; message: string }> {
    const fp = getWorkspaceMemoryPath(workDir);
    try {
      return await this.withFileLock(fp, async () => {
        const entries = this.readEntries(workDir);
        const beforeLen = entries.length;
        const filtered = entries.filter((e) => !e.includes(text.trim()));
        if (filtered.length === beforeLen) return { ok: false, message: '未找到匹配的条目。' };

        this.writeEntries(workDir, filtered);
        const summary = text.length > 80 ? text.slice(0, 80) + '…' : text;
        this.events.emit('memory-changed', { agentName: 'global', action: 'remove', summary });
        createMemoryFootprint({ target: 'workspace', action: 'remove', content: text, workspacePath: workDir, source: this.footprintSource });
        return { ok: true, message: '已删除。' };
      });
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ELOCKED') {
        return { ok: false, message: '工作区记忆文件正被其他会话操作，请稍后重试。' };
      }
      throw err;
    }
  }

  async removeByContents(workDir: string, contents: string[]): Promise<number> {
    const fp = getWorkspaceMemoryPath(workDir);
    try {
      return await this.withFileLock(fp, async () => {
        const entries = this.readEntries(workDir);
        const beforeLen = entries.length;
        const filtered = entries.filter((e) => !contents.includes(e));
        this.writeEntries(workDir, filtered);
        return beforeLen - filtered.length;
      });
    } catch {
      return 0;
    }
  }

  readByAgent(workDir: string): string[] {
    return this.readEntries(workDir);
  }

  readAll(workDir: string): string[] {
    return this.readEntries(workDir);
  }

  renderAllSnapshot(workDir: string): string {
    const entries = this.readEntries(workDir);
    if (entries.length === 0) return '';
    return entries.map((e) => `- ${e}`).join('\n');
  }

  getStats(workDir: string): { used: number; limit: number; percentage: number; entryCount: number } {
    const entries = this.readEntries(workDir);
    const used = entries.reduce((sum, e) => sum + e.length, 0);
    const percentage = Math.min(100, Math.round((used / WORKSPACE_MEMORY_LIMIT) * 100));
    return { used, limit: WORKSPACE_MEMORY_LIMIT, percentage, entryCount: entries.length };
  }

  findAgentWorkspaces(): Array<{ workDir: string; entries: string[] }> {
    const dir = getWorkspaceMemoryDir();
    if (!fs.existsSync(dir)) return [];
    const results: Array<{ workDir: string; entries: string[] }> = [];
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
    for (const file of files) {
      const workDir = file.replace(/\.md$/, '');
      const entries = this.readEntries(workDir);
      if (entries.length > 0) {
        results.push({ workDir, entries });
      }
    }
    return results;
  }

  async promoteEntries(workDir: string, contents: string[]): Promise<number> {
    return this.removeByContents(workDir, contents);
  }
}
