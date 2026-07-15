import { getDb } from './connection';

export type MemoryFootprintSource = 'session' | 'summary' | 'dreaming';

export interface MemoryFootprint {
  id: string;
  sessionId: string | null;
  target: 'memory' | 'user' | 'workspace';
  action: 'add' | 'replace' | 'remove';
  content: string;
  oldContent: string | null;
  workspacePath: string | null;
  source: MemoryFootprintSource | null;
  createdAt: string;
}

export interface CreateMemoryFootprintInput {
  sessionId?: string | null;
  target: 'memory' | 'user' | 'workspace';
  action: 'add' | 'replace' | 'remove';
  content: string;
  oldContent?: string | null;
  workspacePath?: string | null;
  source?: MemoryFootprintSource;
}

export function createMemoryFootprint(input: CreateMemoryFootprintInput): void {
  if (process.env.ZERONE_DISABLE_MEMORY_FOOTPRINTS === 'true') {
    return;
  }
  const db = getDb();
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO memory_footprints (id, session_id, target, action, content, old_content, workspace_path, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  ).run(id, input.sessionId ?? null, input.target, input.action, input.content, input.oldContent ?? null, input.workspacePath ?? null, input.source ?? null);
}

export function listMemoryFootprints(opts?: {
  target?: 'memory' | 'user' | 'workspace';
  action?: 'add' | 'replace' | 'remove';
  limit?: number;
  offset?: number;
}): MemoryFootprint[] {
  const db = getDb();
  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (opts?.target) {
    conditions.push('target = ?');
    params.push(opts.target);
  }
  if (opts?.action) {
    conditions.push('action = ?');
    params.push(opts.action);
  }

  let sql = 'SELECT * FROM memory_footprints';
  if (conditions.length > 0) {
    sql += ' WHERE ' + conditions.join(' AND ');
  }
  sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  params.push(opts?.limit ?? 50, opts?.offset ?? 0);

  const rows = db.prepare(sql).all(...params) as Array<{
    id: string;
    session_id: string | null;
    target: string;
    action: string;
    content: string;
    old_content: string | null;
    workspace_path: string | null;
    source: string | null;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    sessionId: r.session_id,
    target: r.target as MemoryFootprint['target'],
    action: r.action as MemoryFootprint['action'],
    content: r.content,
    oldContent: r.old_content,
    workspacePath: r.workspace_path,
    source: isKnownSource(r.source) ? r.source : null,
    createdAt: r.created_at,
  }));
}

function isKnownSource(value: string | null): value is MemoryFootprintSource {
  return value === 'session' || value === 'summary' || value === 'dreaming';
}

export function getMemoryFootprintCount(opts?: {
  target?: 'memory' | 'user' | 'workspace';
  action?: 'add' | 'replace' | 'remove';
}): number {
  const db = getDb();
  const conditions: string[] = [];
  const params: (string)[] = [];

  if (opts?.target) {
    conditions.push('target = ?');
    params.push(opts.target);
  }
  if (opts?.action) {
    conditions.push('action = ?');
    params.push(opts.action);
  }

  let sql = 'SELECT COUNT(*) as cnt FROM memory_footprints';
  if (conditions.length > 0) {
    sql += ' WHERE ' + conditions.join(' AND ');
  }

  const row = db.prepare(sql).get(...params) as { cnt: number } | undefined;
  return row?.cnt ?? 0;
}
