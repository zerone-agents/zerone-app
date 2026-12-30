import crypto from 'crypto';
import { getDb } from './connection';
import type { CronExecution } from '@/types';
import { updateSessionStatus } from './sessions';
import { withSessionWrite } from '../session-store/origins';

export type ClaimCronExecutionResult =
  | { kind: 'claimed'; executionId: string }
  | { kind: 'skipped'; executionId: string }
  | { kind: 'duplicate'; executionId: string; status: CronExecution['status'] };

export interface ClaimCronExecutionInput {
  cronTaskId: string;
  prompt: string;
  scheduledFireTime: number | null;
}

export function claimCronExecution(input: ClaimCronExecutionInput): ClaimCronExecutionResult {
  const db = getDb();
  const claim = db.transaction((claimInput: ClaimCronExecutionInput): ClaimCronExecutionResult => {
    const duplicate = db.prepare(
      `SELECT id, status FROM cron_executions
       WHERE cron_task_id = ? AND scheduled_fire_time = ?
       LIMIT 1`
    ).get(claimInput.cronTaskId, claimInput.scheduledFireTime) as
      | { id: string; status: CronExecution['status'] }
      | undefined;

    if (duplicate) {
      consumeScheduledFire(db, claimInput.cronTaskId, claimInput.scheduledFireTime);
      return {
        kind: 'duplicate',
        executionId: duplicate.id,
        status: duplicate.status,
      };
    }

    const activeExecution = db.prepare(
      `SELECT id FROM cron_executions
       WHERE cron_task_id = ? AND status IN ('pending', 'running')
       LIMIT 1`
    ).get(claimInput.cronTaskId) as { id: string } | undefined;
    const executionId = crypto.randomBytes(16).toString('hex');

    if (activeExecution) {
      db.prepare(
        `INSERT INTO cron_executions
         (id, cron_task_id, session_id, prompt, status, skip_reason, completed_at, scheduled_fire_time)
         VALUES (?, ?, NULL, ?, 'skipped', 'task_already_running', datetime('now'), ?)`
      ).run(executionId, claimInput.cronTaskId, claimInput.prompt, claimInput.scheduledFireTime);
      consumeScheduledFire(db, claimInput.cronTaskId, claimInput.scheduledFireTime);
      return { kind: 'skipped', executionId };
    }

    db.prepare(
      `INSERT INTO cron_executions
       (id, cron_task_id, session_id, prompt, status, scheduled_fire_time)
       VALUES (?, ?, NULL, ?, 'pending', ?)`
    ).run(executionId, claimInput.cronTaskId, claimInput.prompt, claimInput.scheduledFireTime);
    consumeScheduledFire(db, claimInput.cronTaskId, claimInput.scheduledFireTime);
    return { kind: 'claimed', executionId };
  });

  return claim(input);
}

function consumeScheduledFire(
  db: ReturnType<typeof getDb>,
  cronTaskId: string,
  scheduledFireTime: number | null,
): void {
  if (scheduledFireTime === null) return;
  db.prepare(
    `UPDATE cron_tasks
     SET last_fired_at = CASE
       WHEN last_fired_at IS NULL OR last_fired_at < ? THEN ?
       ELSE last_fired_at
     END
     WHERE id = ?`
  ).run(scheduledFireTime, scheduledFireTime, cronTaskId);
}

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
  if (updates.status && TERMINAL_CRON_EXECUTION_STATUSES.has(updates.status)) {
    setClauses.push('completed_at = ?');
    values.push(now);
    setClauses.push('read_at = NULL');
  }

  if (setClauses.length === 0) return;
  values.push(id);
  db.prepare(`UPDATE cron_executions SET ${setClauses.join(', ')} WHERE id = ?`).run(...values);
}

export function recoverInterruptedCronExecutions(): number {
  const db = getDb();
  const result = db.prepare(
    `UPDATE cron_executions
     SET status = 'interrupted', completed_at = datetime('now')
     WHERE status IN ('pending', 'running') AND window_state IS NULL`
  ).run();
  return result.changes;
}

/** @deprecated Use recoverInterruptedCronExecutions for process-startup recovery. */
export function recoverStaleExecutions(): number {
  return recoverInterruptedCronExecutions();
}

export function markCronExecutionInterrupted(id: string, reason: string): void {
  updateCronExecution(id, { status: 'interrupted', error: reason });
}

export function setCronTaskValidationError(id: string, error: string | null): void {
  const db = getDb();
  db.prepare('UPDATE cron_tasks SET validation_error = ? WHERE id = ?').run(error, id);
}

export function getActiveCronExecutionTaskIds(): string[] {
  const db = getDb();
  const rows = db.prepare(
    `SELECT DISTINCT cron_task_id FROM cron_executions
     WHERE status IN ('pending', 'running')`
  ).all() as { cron_task_id: string }[];
  return rows.map((r) => r.cron_task_id);
}

export function getStaleCronExecutions(timeoutMs: number): CronExecution[] {
  const db = getDb();
  return db.prepare(
    `SELECT * FROM cron_executions
     WHERE status IN ('pending', 'running')
     AND started_at < datetime('now', '-' || ? || ' seconds')`
  ).all(timeoutMs / 1000) as CronExecution[];
}

export function getCronExecutions(cronTaskId: string, limit = 20, offset = 0, unreadOnly = false, date?: string): CronExecution[] {
  const db = getDb();
  const unreadClause = unreadOnly ? " AND e.read_at IS NULL AND e.status IN ('succeeded', 'failed', 'interrupted', 'timeout')" : '';
  const dateClause = date ? " AND date(e.started_at) = ?" : '';
  return db.prepare(
    `SELECT e.* FROM cron_executions e LEFT JOIN chat_sessions s ON s.id = e.session_id WHERE e.cron_task_id = ? AND (e.session_id IS NULL OR s.status = 'active') AND COALESCE(e.archived, 0) = 0${unreadClause}${dateClause} ORDER BY e.started_at DESC LIMIT ? OFFSET ?`
  ).all(...(date ? [cronTaskId, date, limit, offset] : [cronTaskId, limit, offset])) as CronExecution[];
}

export function getCronExecutionsCount(cronTaskId: string, unreadOnly = false, date?: string): number {
  const db = getDb();
  const unreadClause = unreadOnly ? " AND e.read_at IS NULL AND e.status IN ('succeeded', 'failed', 'interrupted', 'timeout')" : '';
  const dateClause = date ? ' AND date(e.started_at) = ?' : '';
  const row = db.prepare(
    `SELECT COUNT(*) as count FROM cron_executions e LEFT JOIN chat_sessions s ON s.id = e.session_id WHERE e.cron_task_id = ? AND (e.session_id IS NULL OR s.status = 'active') AND COALESCE(e.archived, 0) = 0${unreadClause}${dateClause}`
  ).get(...(date ? [cronTaskId, date] : [cronTaskId])) as { count: number } | undefined;
  return row?.count ?? 0;
}

export function getCronExecutionDates(cronTaskId: string): string[] {
  return (getDb().prepare(
    "SELECT strftime('%Y/%m/%d', e.started_at) AS date FROM cron_executions e LEFT JOIN chat_sessions s ON s.id = e.session_id WHERE e.cron_task_id = ? AND (e.session_id IS NULL OR s.status = 'active') AND COALESCE(e.archived, 0) = 0 GROUP BY date ORDER BY MAX(e.started_at) DESC"
  ).all(cronTaskId) as Array<{ date: string }>).map((row) => row.date);
}

export function getCronExecution(id: string): CronExecution | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM cron_executions WHERE id = ?').get(id) as CronExecution | undefined;
}

export function markCronExecutionRead(id: string): void {
  getDb().prepare("UPDATE cron_executions SET read_at = datetime('now') WHERE id = ? AND status IN ('succeeded', 'failed', 'interrupted', 'timeout')").run(id);
}

export function markCronTaskExecutionsRead(cronTaskId: string): void {
  getDb().prepare("UPDATE cron_executions SET read_at = datetime('now') WHERE cron_task_id = ? AND read_at IS NULL AND status IN ('succeeded', 'failed', 'interrupted', 'timeout')").run(cronTaskId);
}

export function archiveCronExecution(id: string): void {
  const db = getDb();
  withSessionWrite(db, () => {
    db.prepare('UPDATE cron_executions SET archived = 1 WHERE id = ?').run(id);
    archiveLegacyHiddenSessionForExecution(db, id);
  });
}

export function archiveCronTaskExecutions(cronTaskId: string): void {
  const db = getDb();
  withSessionWrite(db, () => {
    db.prepare('UPDATE cron_executions SET archived = 1 WHERE cron_task_id = ?').run(cronTaskId);
    const ids = db.prepare('SELECT id FROM cron_executions WHERE cron_task_id = ?').pluck().all(cronTaskId) as string[];
    for (const executionId of ids) archiveLegacyHiddenSessionForExecution(db, executionId);
  });
}

/**
 * Legacy independent tasks own their hidden session, so archiving their run may
 * archive that hidden session. Owner-bound runs only reference the user's chat
 * and must never archive it.
 */
function archiveLegacyHiddenSessionForExecution(db: ReturnType<typeof getDb>, executionId: string): void {
  const row = db.prepare(`SELECT e.session_id, t.owner_session_id, s.hidden
    FROM cron_executions e
    LEFT JOIN cron_tasks t ON t.id = e.cron_task_id
    LEFT JOIN chat_sessions s ON s.id = e.session_id
    WHERE e.id = ?`).get(executionId) as
    | { session_id: string | null; owner_session_id: string | null; hidden: number | null }
    | undefined;
  if (row?.session_id && !row.owner_session_id && row.hidden === 1) {
    updateSessionStatus(row.session_id, 'archived');
  }
}

export function isCronClaimCurrent(executionId: string, sessionId: string, claimEpoch: number): boolean {
  const row = getDb().prepare(`SELECT 1 FROM cron_executions
    WHERE id = ? AND session_id = ? AND claim_epoch = ? AND window_state = 'claimed'
      AND status NOT IN ('succeeded','failed','skipped','interrupted','timeout')`).get(executionId, sessionId, claimEpoch);
  return Boolean(row);
}

/** Extract the final assistant text committed for one generation, if present. */
export function readCronGenerationOutput(db: ReturnType<typeof getDb>, sessionId: string, generationId: string): string | null {
  const rows = db.prepare(`SELECT m.message_json FROM sdk_generation_records g
    JOIN sdk_message_records m ON m.record_id = g.record_id
    WHERE g.app_session_id = ? AND g.generation_id = ? ORDER BY g.ordinal ASC`)
    .all(sessionId, generationId) as Array<{ message_json: string }>;
  for (let i = rows.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(rows[i].message_json) as { role?: string; content?: unknown; message?: { role?: string; content?: unknown } };
      const message = parsed.message && typeof parsed.message === 'object' ? parsed.message : parsed;
      if (message.role !== 'assistant') continue;
      if (typeof message.content === 'string') return message.content;
      if (Array.isArray(message.content)) {
        const text = message.content
          .filter((block): block is { type: string; text: string } => !!block && typeof block === 'object' && (block as { type?: string }).type === 'text' && typeof (block as { text?: unknown }).text === 'string')
          .map((block) => block.text)
          .join('');
        if (text) return text;
      }
    } catch { /* try an earlier record */ }
  }
  return null;
}

/**
 * Reconcile an owner-bound execution from durable generation state. Only fills
 * non-terminal rows (or rows matching this generation) and never re-dispatches.
 */
export function reconcileCronExecutionOutcome(executionId: string): void {
  const db = getDb();
  db.transaction(() => {
    const row = db.prepare('SELECT id, session_id, generation_id, status, window_end_at, output FROM cron_executions WHERE id = ?')
      .get(executionId) as { id: string; session_id: string | null; generation_id: string | null; status: CronExecution['status']; window_end_at: number | null; output: string | null } | undefined;
    if (!row || !row.generation_id || TERMINAL_CRON_EXECUTION_STATUSES.has(row.status)) return;
    const gen = db.prepare('SELECT commit_token, business_outcome, interrupted_at FROM stream_generations WHERE session_id = ? AND generation_id = ?')
      .get(row.session_id ?? '', row.generation_id) as { commit_token: string | null; business_outcome: string | null; interrupted_at: number | null } | undefined;
    if (!gen) return;
    let status: CronExecution['status'] | null = null;
    if (gen.commit_token !== null || gen.business_outcome === 'completed') status = 'succeeded';
    else if (gen.interrupted_at !== null || gen.business_outcome === 'interrupted') status = 'interrupted';
    else if (gen.business_outcome === 'failed') status = 'failed';
    if (!status) return;
    const now = new Date().toISOString().replace('T', ' ').split('.')[0];
    const output = row.output ?? (status === 'succeeded' ? readCronGenerationOutput(db, row.session_id ?? '', row.generation_id) : null);
    db.prepare(`UPDATE cron_executions SET status = ?, output = COALESCE(?, output),
      window_state = 'closed', completed_at = COALESCE(completed_at, ?) WHERE id = ? AND status NOT IN ('succeeded','failed','skipped','interrupted','timeout')`)
      .run(status, output, now, executionId);
    if (row.window_end_at !== null && status !== 'interrupted') {
      confirmCoveredWindowWatermark(db, executionId);
    }
  }).immediate();
}

function confirmCoveredWindowWatermark(db: ReturnType<typeof getDb>, executionId: string): void {
  db.prepare(`UPDATE cron_tasks SET last_confirmed_fire_at = MAX(COALESCE(last_confirmed_fire_at, 0), (SELECT window_end_at FROM cron_executions WHERE id = ?))
    WHERE id = (SELECT cron_task_id FROM cron_executions WHERE id = ?)`).run(executionId, executionId);
}

export function getCronUnreadCounts(visibleTaskIds?: Set<string>): { total: number; taskIds: string[] } {
  const rows = getDb().prepare("SELECT e.cron_task_id FROM cron_executions e INNER JOIN cron_tasks t ON t.id = e.cron_task_id LEFT JOIN chat_sessions s ON s.id = e.session_id WHERE (e.session_id IS NULL OR s.status = 'active') AND COALESCE(e.archived, 0) = 0 AND e.read_at IS NULL AND e.status IN ('succeeded', 'failed', 'interrupted', 'timeout')").all() as Array<{ cron_task_id: string }>;
  const visibleRows = visibleTaskIds ? rows.filter((row) => visibleTaskIds.has(row.cron_task_id)) : rows;
  return { total: visibleRows.length, taskIds: [...new Set(visibleRows.map((row) => row.cron_task_id))] };
}

export function deleteCronExecutionsForTask(cronTaskId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM cron_executions WHERE cron_task_id = ?').run(cronTaskId);
}

export function deleteCronExecution(id: string): void {
  const db = getDb();
  db.prepare('DELETE FROM cron_executions WHERE id = ?').run(id);
}

const TERMINAL_CRON_EXECUTION_STATUSES = new Set([
  'succeeded',
  'failed',
  'skipped',
  'interrupted',
  'timeout',
]);
