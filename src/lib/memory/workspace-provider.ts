import path from 'path';
import fs from 'fs';
import os from 'os';
import { EventEmitter } from 'node:events';
import { lock } from 'proper-lockfile';
import { scanMemoryContent } from './security';
import { WORKSPACE_MEMORY_LIMIT } from './format';

export interface WorkspaceMemoryEntry {
  time: string;
  agentId: string;
  content: string;
}

export interface WorkspaceMemoryChangedEvent {
  agentName: string;
  action: 'add' | 'replace' | 'remove';
  summary: string;
}

function escapeWorkspacePath(workDir: string): string {
  // Normalize to forward slashes, then escape
  const normalized = path.normalize(workDir).replace(/\\/g, '/');
  return normalized.replace(/[^a-zA-Z0-9]/g, '_').replace(/_{2,}/g, '_').replace(/^_+|_+$/g, '') + '.jsonl';
}

function getWorkspaceDir(): string {
  return path.join(os.homedir(), '.yione', 'memories', '.workspaces');
}

function getWorkspaceFilePath(workDir: string): string {
  return path.join(getWorkspaceDir(), escapeWorkspacePath(workDir));
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export class WorkspaceMemoryProvider {
  readonly events = new EventEmitter();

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

  private readEntries(workDir: string): WorkspaceMemoryEntry[] {
    const fp = getWorkspaceFilePath(workDir);
    if (!fs.existsSync(fp)) return [];
    const lines = fs.readFileSync(fp, 'utf-8').trim().split('\n').filter(Boolean);
    const entries: WorkspaceMemoryEntry[] = [];
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as WorkspaceMemoryEntry;
        if (parsed && typeof parsed.time === 'string' && typeof parsed.agentId === 'string' && typeof parsed.content === 'string') {
          entries.push(parsed);
        }
      } catch { /* skip invalid lines */ }
    }
    return entries;
  }

  private writeEntries(workDir: string, entries: WorkspaceMemoryEntry[]): void {
    const fp = getWorkspaceFilePath(workDir);
    const dir = path.dirname(fp);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const content = entries.length === 0 ? '' : entries.map(e => JSON.stringify(e)).join('\n') + '\n';
    fs.writeFileSync(fp, content, 'utf-8');
  }

  private enforceLimit(entries: WorkspaceMemoryEntry[]): WorkspaceMemoryEntry[] {
    const result = [...entries];
    let total = result.reduce((sum, e) => sum + e.content.length, 0);
    while (total > WORKSPACE_MEMORY_LIMIT && result.length > 1) {
      const dropped = result.shift()!;
      total -= dropped.content.length;
    }
    if (total > WORKSPACE_MEMORY_LIMIT && result.length === 1) {
      return [];
    }
    return result;
  }

  async add(workDir: string, agentId: string, content: string): Promise<{ ok: boolean; message: string }> {
    content = content.trim();
    if (!content) return { ok: false, message: '内容不能为空。' };

    const fp = getWorkspaceFilePath(workDir);
    try {
      return await this.withFileLock(fp, async () => {
        const entries = this.readEntries(workDir);
        const existingContents = entries.map(e => e.content);

        const scanResult = scanMemoryContent(content, existingContents);
        if (!scanResult.safe) {
          return { ok: false, message: scanResult.reason! };
        }

        entries.push({
          time: new Date().toISOString(),
          agentId,
          content,
        });

        const trimmed = this.enforceLimit(entries);
        const removedCount = entries.length - trimmed.length;
        this.writeEntries(workDir, trimmed);

        const summary = content.length > 80 ? content.slice(0, 80) + '…' : content;
        this.events.emit('memory-changed', { agentName: agentId, action: 'add', summary });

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

  async replace(workDir: string, agentId: string, oldText: string, newText: string): Promise<{ ok: boolean; message: string }> {
    const fp = getWorkspaceFilePath(workDir);
    try {
      return await this.withFileLock(fp, async () => {
        const entries = this.readEntries(workDir);
        const targetIndex = entries.findIndex(e => e.content.includes(oldText.trim()));
        if (targetIndex === -1) return { ok: false, message: '未找到匹配的条目。' };

        entries[targetIndex] = {
          ...entries[targetIndex],
          time: new Date().toISOString(),
          agentId,
          content: newText,
        };

        this.writeEntries(workDir, entries);
        const summary = newText.length > 80 ? newText.slice(0, 80) + '…' : newText;
        this.events.emit('memory-changed', { agentName: agentId, action: 'replace', summary });
        return { ok: true, message: '已替换。' };
      });
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'ELOCKED') {
        return { ok: false, message: '工作区记忆文件正被其他会话操作，请稍后重试。' };
      }
      throw err;
    }
  }

  async remove(workDir: string, agentId: string, text: string): Promise<{ ok: boolean; message: string }> {
    const fp = getWorkspaceFilePath(workDir);
    try {
      return await this.withFileLock(fp, async () => {
        const entries = this.readEntries(workDir);
        const beforeLen = entries.length;
        const filtered = entries.filter(e => !e.content.includes(text.trim()));
        if (filtered.length === beforeLen) return { ok: false, message: '未找到匹配的条目。' };

        this.writeEntries(workDir, filtered);
        const summary = text.length > 80 ? text.slice(0, 80) + '…' : text;
        this.events.emit('memory-changed', { agentName: agentId, action: 'remove', summary });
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
    const fp = getWorkspaceFilePath(workDir);
    try {
      return await this.withFileLock(fp, async () => {
        const entries = this.readEntries(workDir);
        const beforeLen = entries.length;
        const filtered = entries.filter(e => !contents.includes(e.content));
        this.writeEntries(workDir, filtered);
        return beforeLen - filtered.length;
      });
    } catch {
      return 0;
    }
  }

  readByAgent(workDir: string, agentId: string): WorkspaceMemoryEntry[] {
    return this.readEntries(workDir).filter(e => e.agentId === agentId);
  }

  readAll(workDir: string): WorkspaceMemoryEntry[] {
    return this.readEntries(workDir);
  }

  renderAllSnapshot(workDir: string): string {
    const entries = this.readEntries(workDir);
    if (entries.length === 0) return '';
    return entries.map(e => `- [${formatDateTime(e.time)}] [${e.agentId}] ${e.content}`).join('\n');
  }

  getStats(workDir: string): { used: number; limit: number; percentage: number; entryCount: number } {
    const entries = this.readEntries(workDir);
    const used = entries.reduce((sum, e) => sum + e.content.length, 0);
    const percentage = Math.min(100, Math.round((used / WORKSPACE_MEMORY_LIMIT) * 100));
    return { used, limit: WORKSPACE_MEMORY_LIMIT, percentage, entryCount: entries.length };
  }

  // ── Global scan for dreaming ──

  findAgentWorkspaces(agentId: string): Array<{ workDir: string; entries: WorkspaceMemoryEntry[] }> {
    const dir = getWorkspaceDir();
    if (!fs.existsSync(dir)) return [];
    const results: Array<{ workDir: string; entries: WorkspaceMemoryEntry[] }> = [];
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl'));
    for (const file of files) {
      const workDir = file.replace(/\.jsonl$/, '');
      const entries = this.readByAgent(workDir, agentId);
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
