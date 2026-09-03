import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDb } from '@/lib/db';
import { formatMemoryRecordProjection } from './record-format';

function memoriesDir(): string {
  return process.env.ZERONE_MEMORIES_DIR || path.join(os.homedir(), '.zerone', 'memories');
}

export function workspaceProjectionPath(workspaceId: string): string {
  return path.join(memoriesDir(), '.workspaces', `${workspaceId}.md`);
}

function scopedContent(scope: 'global' | 'user', title: string, locale: 'en' | 'zh'): string {
  const rows = getDb().prepare(`SELECT content, importance, updated_at FROM memory_records WHERE scope = ? AND status = 'active'
    ORDER BY importance DESC, updated_at DESC, id ASC`).all(scope) as Array<{ content: string; importance: number; updated_at: string }>;
  return `${title}\n\n${rows.map((row) => formatMemoryRecordProjection(row.content, row.importance, row.updated_at, locale)).join('\n\n---\n\n')}\n`;
}

export function memoryProjectionContent(scope: 'global' | 'user' | 'workspace', workspaceId?: string, locale: 'en' | 'zh' = 'en'): string {
  if (scope === 'global') return scopedContent('global', '# Global Memory', locale);
  if (scope === 'user') return scopedContent('user', '# User Profile', locale);
  if (!workspaceId) throw new Error('workspaceId is required for workspace projection.');
  const rows = getDb().prepare(`SELECT content, importance, updated_at FROM memory_records WHERE scope = 'workspace' AND workspace_id = ? AND status = 'active'
    ORDER BY importance DESC, updated_at DESC, id ASC`).all(workspaceId) as Array<{ content: string; importance: number; updated_at: string }>;
  return `# Workspace Memory\n\n${rows.map((row) => formatMemoryRecordProjection(row.content, row.importance, row.updated_at, locale)).join('\n\n---\n\n')}\n`;
}

export function projectMemoryMarkdown(): void {
  const dir = memoriesDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'MEMORY.md'), memoryProjectionContent('global'), 'utf-8');
  fs.writeFileSync(path.join(dir, 'USER.md'), memoryProjectionContent('user'), 'utf-8');
  const workspaceDir = path.join(dir, '.workspaces');
  fs.mkdirSync(workspaceDir, { recursive: true });
  const workspaces = getDb().prepare('SELECT id FROM memory_workspaces').all() as Array<{ id: string }>;
  for (const workspace of workspaces) {
    fs.writeFileSync(workspaceProjectionPath(workspace.id), memoryProjectionContent('workspace', workspace.id), 'utf-8');
  }
}

let queued = false;
export function scheduleMemoryProjection(): void {
  if (queued) return;
  queued = true;
  setTimeout(() => {
    queued = false;
    try { projectMemoryMarkdown(); } catch (error) { console.warn('[memory-projection] failed', error); }
  }, 0);
}
