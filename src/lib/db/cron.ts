import crypto from 'crypto';
import { getDb } from './connection';
import { ensureCronExecutionsMigration } from './migrations';
import type { CronExecution } from '@/types';

export function createCronExecution(cronTaskId: string, sessionId: string | null, prompt: string): string {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  db.prepare(
    'INSERT INTO cron_executions (id, cron_task_id, session_id, prompt, status) VALUES (?, ?, ?, ?, ?)'
  ).run(id, cronTaskId, sessionId, prompt, 'running');
  return id;
}

export function createExecutionIfNotExists(
  cronTaskId: string,
  prompt: string,
  scheduledFireTime: number
): string | null {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');

  const result = db.prepare(
    `INSERT OR IGNORE INTO cron_executions
     (id, cron_task_id, session_id, prompt, status, scheduled_fire_time)
     VALUES (?, ?, NULL, ?, 'pending', ?)`
  ).run(id, cronTaskId, prompt, scheduledFireTime);

  if (result.changes === 0) {
    return null;
  }
  return id;
}

export function updateCronExecution(id: string, updates: {
  session_id?: string | null;
  status?: string;
  output?: string;
  error?: string | null;
}): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const setClauses: string[] = [];
  const values: (string | null)[] = [];

  if (updates.session_id !== undefined) {
    setClauses.push('session_id = ?');
    values.push(updates.session_id);
  }
  if (updates.status !== undefined) {
    setClauses.push('status = ?');
    values.push(updates.status);
  }
  if (updates.output !== undefined) {
    setClauses.push('output = ?');
    values.push(updates.output);
  }
  if (updates.error !== undefined) {
    setClauses.push('error = ?');
    values.push(updates.error);
  }
  if (updates.status && ['completed', 'stopped', 'succeeded', 'failed', 'timeout', 'cancelled', 'orphaned'].includes(updates.status)) {
    setClauses.push('completed_at = ?');
    values.push(now);
  }

  if (setClauses.length === 0) return;
  values.push(id);
  db.prepare(`UPDATE cron_executions SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);
}

export function recoverStaleExecutions(): number {
  const db = getDb();
  ensureCronExecutionsMigration(db);
  const result = db.prepare(
    `UPDATE cron_executions
     SET status = 'orphaned', completed_at = datetime('now')
     WHERE status = 'running'
     AND started_at < datetime('now', '-5 minutes')`
  ).run();

  if (result.changes > 0) {
    console.warn(`[cron] Recovered ${result.changes} orphaned execution(s)`);
  }
  return result.changes;
}

export function getActiveCronExecutionTaskIds(): string[] {
  const db = getDb();
  ensureCronExecutionsMigration(db);
  const rows = db.prepare(
    `SELECT DISTINCT cron_task_id FROM cron_executions
     WHERE status IN ('pending', 'running')`
  ).all() as { cron_task_id: string }[];
  return rows.map((r) => r.cron_task_id);
}

export function getStaleCronExecutions(timeoutMs: number): CronExecution[] {
  const db = getDb();
  ensureCronExecutionsMigration(db);
  return db.prepare(
    `SELECT * FROM cron_executions
     WHERE status IN ('pending', 'running')
     AND started_at < datetime('now', '-' || ? || ' seconds')`
  ).all(timeoutMs / 1000) as CronExecution[];
}

export function getCronExecutions(cronTaskId: string, limit = 20, offset = 0): CronExecution[] {
  const db = getDb();
  return db.prepare(
    'SELECT * FROM cron_executions WHERE cron_task_id = ? ORDER BY started_at DESC LIMIT ? OFFSET ?'
  ).all(cronTaskId, limit, offset) as CronExecution[];
}

export function getCronExecutionsCount(cronTaskId: string): number {
  const db = getDb();
  const row = db.prepare(
    'SELECT COUNT(*) as count FROM cron_executions WHERE cron_task_id = ?'
  ).get(cronTaskId) as { count: number } | undefined;
  return row?.count ?? 0;
}

export function getCronExecution(id: string): CronExecution | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM cron_executions WHERE id = ?').get(id) as CronExecution | undefined;
}

export function deleteCronExecutionsForTask(cronTaskId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM cron_executions WHERE cron_task_id = ?').run(cronTaskId);
}

export function deleteCronExecution(id: string): void {
  const db = getDb();
  db.prepare('DELETE FROM cron_executions WHERE id = ?').run(id);
}
