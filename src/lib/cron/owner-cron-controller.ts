import crypto from 'node:crypto';
import { getDb, reconcileCronExecutionOutcome } from '@/lib/db';
import { getStreamRegistry } from '@/lib/stream-registry';
import { broadcastCronTaskChanged } from '@/lib/ws-server';
import { computeOwnerPauseReason } from './owner-context';
import type { OwnerCronTask } from './cron-storage';
import { CronSessionBusyError, CronShutdownNotStartedError, CronStoppedError, executeOwnedCronInSession } from './owner-executor';
import { isShutdownBlocked } from '../shutdown-gate';

const TERMINAL_SQL = "'succeeded','failed','skipped','interrupted','timeout'";

export interface OwnerCronRunContext {
  executionId: string;
  task: OwnerCronTask;
  sessionId: string;
  claimEpoch: number;
  coalescedCount: number;
  scheduledStart: number | null;
  scheduledEnd: number | null;
  isManual: boolean;
  clientMessageId: string;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  getBoundGenerationId: () => string | null;
  confirmHandoff(info?: { generationId?: string | null; messageReceipt?: string | null }): boolean;
  isClaimCurrent(): boolean;
}

export type OwnerCronExecutor = (ctx: OwnerCronRunContext) => Promise<{ output?: string } | void>;

export interface OwnerExecutionRecord {
  id: string;
  cron_task_id: string;
  session_id: string | null;
  prompt: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'interrupted' | 'timeout';
  output: string | null;
  error: string | null;
  skip_reason: string | null;
  started_at: string;
  completed_at: string | null;
  read_at: string | null;
  scheduled_fire_time: number | null;
  window_state: 'open' | 'ready' | 'claimed' | 'closed' | null;
  window_start_at: number | null;
  window_end_at: number | null;
  coalesced_count: number;
  claim_epoch: number;
  generation_id: string | null;
  handoff_confirmed_at: number | null;
  message_receipt: string | null;
  input_client_message_id: string | null;
}

interface ActiveRun {
  executionId: string;
  sessionId: string;
  claimEpoch: number;
  controller: AbortController;
  promise: Promise<void>;
  timedOut: boolean;
  busyRequeued?: boolean;
}

interface ExecutionWindowRow {
  id: string;
  cron_task_id: string;
  session_id: string | null;
  status: string;
  scheduled_fire_time: number | null;
  window_state: string | null;
  window_start_at: number | null;
  window_end_at: number | null;
  coalesced_count: number;
  claim_epoch: number;
  generation_id: string | null;
  handoff_confirmed_at: number | null;
  message_receipt: string | null;
  input_client_message_id: string | null;
}

/**
 * Requeue a claimed window without consuming it. Scheduled windows merge every
 * unhanded-off pending scheduled window of the same task into this row (earliest
 * scheduled_fire_time, summed count, minimal rows); manual windows (null
 * scheduled_fire_time) never merge with scheduled or other manual rows.
 */
function requeueClaimedWindowToReady(
  db: ReturnType<typeof getDb>,
  executionId: string,
  opts: { expectedClaimEpoch?: number; requireNoHandoffEvidence?: boolean } = {},
): boolean {
  return db.transaction(() => {
    const target = db.prepare('SELECT * FROM cron_executions WHERE id = ?').get(executionId) as ExecutionWindowRow | undefined;
    if (!target) return false;
    if (opts.expectedClaimEpoch !== undefined && target.claim_epoch !== opts.expectedClaimEpoch) return false;
    if (target.window_state !== 'claimed' || (target.status !== 'pending' && target.status !== 'running')) return false;
    if (opts.requireNoHandoffEvidence && (target.generation_id !== null || target.handoff_confirmed_at !== null || target.message_receipt !== null)) {
      return false;
    }
    const epochClause = opts.expectedClaimEpoch !== undefined ? ' AND claim_epoch = ?' : '';
    const epochParams = opts.expectedClaimEpoch !== undefined ? [opts.expectedClaimEpoch] : [];
    if (target.scheduled_fire_time === null) {
      const res = db.prepare(`UPDATE cron_executions
        SET window_state = 'ready', status = 'pending', generation_id = NULL, claim_epoch = claim_epoch + 1
        WHERE id = ? AND window_state = 'claimed' AND status IN ('pending','running')${epochClause}`)
        .run(executionId, ...epochParams);
      return res.changes === 1;
    }
    const others = db.prepare(`SELECT * FROM cron_executions
      WHERE cron_task_id = ? AND id != ? AND scheduled_fire_time IS NOT NULL
        AND window_state IN ('open','ready') AND status = 'pending'`)
      .all(target.cron_task_id, executionId) as ExecutionWindowRow[];
    const all = [target, ...others];
    const fireTimes = all.map(r => r.scheduled_fire_time).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const scheduledFire = fireTimes.length > 0 ? Math.min(...fireTimes) : null;
    const starts = all.map(r => r.window_start_at ?? r.scheduled_fire_time)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const ends = all.map(r => r.window_end_at ?? r.scheduled_fire_time)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const count = all.reduce((sum, r) => sum + Math.max(1, Number(r.coalesced_count) || 1), 0);
    if (others.length > 0) {
      db.prepare(`DELETE FROM cron_executions WHERE id IN (${others.map(() => '?').join(',')})`)
        .run(...others.map(r => r.id));
    }
    const res = db.prepare(`UPDATE cron_executions
      SET window_state = 'ready', status = 'pending', generation_id = NULL,
          scheduled_fire_time = ?, window_start_at = ?, window_end_at = ?, coalesced_count = ?,
          claim_epoch = claim_epoch + 1
      WHERE id = ? AND window_state = 'claimed' AND status IN ('pending','running')${epochClause}`)
      .run(scheduledFire, starts.length > 0 ? Math.min(...starts) : null,
        ends.length > 0 ? Math.max(...ends) : null, count, executionId, ...epochParams);
    return res.changes === 1;
  }).immediate();
}

export interface OwnerCronControllerOptions {
  ownerExecutor?: OwnerCronExecutor;
  now?: () => number;
  timeoutMs?: number;
  isSessionBusy?: (sessionId: string) => boolean;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  /**
   * Bounded wait for in-flight runs without local handoff evidence to receive
   * and parse a pre-start shutdown 503 before aborting. Defaults to
   * min(1500, drainMs), or 0 when drainMs <= 0. Explicit value overrides for tests.
   */
  shutdownReceiptGraceMs?: number;
}

function sqlNow(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').split('.')[0];
}

function mapTask(row: Record<string, unknown>): OwnerCronTask {
  return {
    id: String(row.id),
    name: (row.name as string | null) ?? undefined,
    cron: String(row.cron),
    prompt: String(row.prompt),
    createdAt: Number(row.created_at),
    lastFiredAt: row.last_fired_at === null ? undefined : Number(row.last_fired_at),
    agentId: (row.agent_id as string | null) ?? undefined,
    model: (row.model_id as string | null) ?? undefined,
    modelSelectionId: (row.model_selection_id as string | null) ?? undefined,
    providerId: (row.provider_id as string | null) ?? undefined,
    enabled: row.enabled !== 0,
    ownerSessionId: (row.owner_session_id as string | null) ?? null,
    ownerCreatedGenerationId: (row.owner_created_generation_id as string | null) ?? null,
    ownerAccountId: (row.owner_account_id as string | null) ?? null,
    ownerWorkspace: (row.owner_workspace as string | null) ?? null,
    ownerPauseReason: (row.owner_pause_reason as string | null) ?? null,
    lastEnqueuedFireAt: row.last_enqueued_fire_at === null || row.last_enqueued_fire_at === undefined ? null : Number(row.last_enqueued_fire_at),
    oneShot: row.one_shot === 1,
  };
}

function defaultIsSessionBusy(sessionId: string): boolean {
  const db = getDb();
  const now = sqlNow(Date.now());
  if (db.prepare('SELECT 1 FROM session_runtime_locks WHERE session_id = ? AND expires_at > ?').get(sessionId, now)) return true;
  const session = db.prepare('SELECT runtime_status FROM chat_sessions WHERE id = ?').get(sessionId) as { runtime_status?: string } | undefined;
  if (session?.runtime_status === 'running' || session?.runtime_status === 'waiting_permission') return true;
  const phase = getStreamRegistry().getSnapshot(sessionId)?.phase;
  if (phase === 'active' || phase === 'reconnecting') return true;
  try {
    const steer = db.prepare(`SELECT 1 FROM session_pending_steers WHERE session_id = ? AND state = 'pending' LIMIT 1`).get(sessionId);
    if (steer) return true;
  } catch { /* table absent in minimal test schemas */ }
  return false;
}

export class OwnerCronController {
  private readonly ownerExecutor: OwnerCronExecutor;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly isBusy: (sessionId: string) => boolean;
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly activeSessions = new Set<string>();
  private accepting = true;
  private pumping = false;

  constructor(private readonly options: OwnerCronControllerOptions = {}) {
    this.ownerExecutor = options.ownerExecutor ?? (async (ctx) => executeOwnedCronInSession(ctx));
    this.now = options.now ?? (() => Date.now());
    this.timeoutMs = options.timeoutMs ?? 30 * 60 * 1000;
    this.isBusy = options.isSessionBusy ?? defaultIsSessionBusy;
  }

  getExecution(executionId: string): OwnerExecutionRecord | undefined {
    return getDb().prepare('SELECT * FROM cron_executions WHERE id = ?').get(executionId) as OwnerExecutionRecord | undefined;
  }

  /**
   * Persist a due point into the task's single open window (or create one).
   * Duplicate scans and points at/before last_enqueued_fire_at are no-ops.
   */
  recordDue(taskOrId: string | Pick<OwnerCronTask, 'id'>, fireTime: number): { executionId: string; coalescedCount: number } | null {
    const taskId = typeof taskOrId === 'string' ? taskOrId : taskOrId.id;
    const db = getDb();
    return db.transaction(() => {
      const row = db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(taskId) as Record<string, unknown> | undefined;
      if (!row || !row.owner_session_id || row.enabled === 0) return null;
      const task = mapTask(row);
      const pauseReason = computeOwnerPauseReason(taskRowBinding(row));
      if (pauseReason) {
        db.prepare('UPDATE cron_tasks SET owner_pause_reason = ? WHERE id = ?').run(pauseReason, taskId);
        return null;
      }
      const lastEnqueued = row.last_enqueued_fire_at === null || row.last_enqueued_fire_at === undefined ? null : Number(row.last_enqueued_fire_at);
      const lastConfirmed = row.last_confirmed_fire_at === null || row.last_confirmed_fire_at === undefined ? null : Number(row.last_confirmed_fire_at);
      if ((lastEnqueued !== null && fireTime <= lastEnqueued) || (lastConfirmed !== null && fireTime <= lastConfirmed)) {
        return null;
      }

      if (task.oneShot) {
        const existing = db.prepare(`SELECT id, coalesced_count FROM cron_executions
          WHERE cron_task_id = ? AND scheduled_fire_time IS NOT NULL AND window_state IS NOT NULL AND status NOT IN (${TERMINAL_SQL}) LIMIT 1`)
          .get(taskId) as { id: string; coalesced_count: number } | undefined;
        if (existing) return { executionId: existing.id, coalescedCount: existing.coalesced_count };
      }

      // Merge new due points into the earliest unhanded-off scheduled window,
      // including a window pushed back to `ready` by SESSION_BUSY/recovery.
      // Manual windows (scheduled_fire_time IS NULL) are never merged here.
      const open = db.prepare(`SELECT id, window_end_at, coalesced_count FROM cron_executions
        WHERE cron_task_id = ? AND scheduled_fire_time IS NOT NULL
          AND window_state IN ('open','ready') AND status = 'pending'
        ORDER BY COALESCE(window_start_at, 0) ASC, rowid ASC LIMIT 1`)
        .get(taskId) as { id: string; window_end_at: number | null; coalesced_count: number } | undefined;

      let result: { executionId: string; coalescedCount: number };
      if (open) {
        db.prepare(`UPDATE cron_executions
          SET window_end_at = MAX(COALESCE(window_end_at, ?), ?), coalesced_count = coalesced_count + 1, window_state = 'open'
          WHERE id = ? AND window_state IN ('open','ready') AND status = 'pending'`)
          .run(fireTime, fireTime, open.id);
        result = { executionId: open.id, coalescedCount: open.coalesced_count + 1 };
      } else {
        const id = crypto.randomUUID();
        db.prepare(`INSERT INTO cron_executions
          (id, cron_task_id, session_id, prompt, status, scheduled_fire_time, window_state, window_start_at, window_end_at, coalesced_count, claim_epoch, input_client_message_id)
          VALUES (?, ?, ?, ?, 'pending', ?, 'open', ?, ?, 1, 1, ?)`)
          .run(id, taskId, task.ownerSessionId, task.prompt, fireTime, fireTime, fireTime, `temp-${crypto.randomUUID()}`);
        result = { executionId: id, coalescedCount: 1 };
      }
      db.prepare('UPDATE cron_tasks SET last_enqueued_fire_at = ?, last_fired_at = MAX(COALESCE(last_fired_at, 0), ?), owner_pause_reason = NULL WHERE id = ?')
        .run(fireTime, fireTime, taskId);
      return result;
    })();
  }

  /** Manual trigger for an owner-bound task: same-session execution, never a hidden session. */
  submitManual(taskOrId: string | Pick<OwnerCronTask, 'id'>): { executionId: string } | null {
    const taskId = typeof taskOrId === 'string' ? taskOrId : taskOrId.id;
    const db = getDb();
    const row = db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(taskId) as Record<string, unknown> | undefined;
    if (!row || !row.owner_session_id) return null;
    const task = mapTask(row);
    const pauseReason = computeOwnerPauseReason(taskRowBinding(row));
    if (pauseReason) {
      db.prepare('UPDATE cron_tasks SET owner_pause_reason = ? WHERE id = ?').run(pauseReason, taskId);
      return null;
    }
    const id = crypto.randomUUID();
    const fireTime = this.now();
    db.prepare(`INSERT INTO cron_executions
      (id, cron_task_id, session_id, prompt, status, scheduled_fire_time, window_state, window_start_at, window_end_at, coalesced_count, claim_epoch, input_client_message_id)
      VALUES (?, ?, ?, ?, 'pending', NULL, 'ready', ?, NULL, 1, 1, ?)`)
      .run(id, taskId, task.ownerSessionId, task.prompt, fireTime, `temp-${crypto.randomUUID()}`);
    void this.pump();
    return { executionId: id };
  }

  /** Synchronous single pass: dispatches at most one Cron run per owning session. */
  async pump(): Promise<void> {
    if (!this.accepting || isShutdownBlocked() || this.pumping) return;
    this.pumping = true;
    try {
      const db = getDb();
      this.refreshTaskPauseReasons();

      const candidates = db.prepare(`SELECT e.*, t.owner_session_id AS owner_sid, t.enabled AS task_enabled
        FROM cron_executions e JOIN cron_tasks t ON t.id = e.cron_task_id
        WHERE e.window_state IN ('open','ready') AND e.status = 'pending'
          AND t.owner_session_id IS NOT NULL AND t.enabled != 0
          AND (t.owner_pause_reason IS NULL OR t.owner_pause_reason = '')
        ORDER BY COALESCE(e.window_start_at, 0) ASC, e.rowid ASC`).all() as Array<OwnerExecutionRecord & { owner_sid: string }>;

      const firstBySession = new Map<string, OwnerExecutionRecord & { owner_sid: string }>();
      for (const candidate of candidates) {
        if (!firstBySession.has(candidate.owner_sid)) firstBySession.set(candidate.owner_sid, candidate);
      }

      for (const [sessionId, candidate] of firstBySession) {
        if (!this.accepting || isShutdownBlocked()) break;
        if (this.activeSessions.has(sessionId) || this.isBusy(sessionId)) continue;
        // Re-verify binding/account inside the claim transaction itself.
        const claimedPair = db.transaction(() => {
          if (isShutdownBlocked()) return null;
          const taskRow = db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(candidate.cron_task_id) as Record<string, unknown> | undefined;
          if (!taskRow || taskRow.enabled === 0) return null;
          const reason = computeOwnerPauseReason(taskRowBinding(taskRow));
          if (reason) {
            db.prepare('UPDATE cron_tasks SET owner_pause_reason = ? WHERE id = ?').run(reason, taskRow.id);
            return null;
          }
          const claimed = db.prepare(`UPDATE cron_executions
            SET window_state = 'claimed', claim_epoch = claim_epoch + 1, session_id = ?
            WHERE id = ? AND window_state IN ('open','ready') AND status = 'pending'`)
            .run(sessionId, candidate.id);
          if (claimed.changes !== 1) return null;
          const freshRow = this.getExecution(candidate.id);
          return freshRow ? { freshRow, taskRow } : null;
        }).immediate();
        if (!claimedPair) continue;
        const { freshRow, taskRow } = claimedPair;

        const controller = new AbortController();
        const entry: ActiveRun = {
          executionId: freshRow.id,
          sessionId,
          claimEpoch: freshRow.claim_epoch,
          controller,
          promise: Promise.resolve(),
          timedOut: false,
        };
        this.activeSessions.add(sessionId);
        this.activeRuns.set(freshRow.id, entry);
        entry.promise = this.runClaimed(freshRow, mapTask(taskRow), entry)
          .finally(() => {
            this.activeRuns.delete(freshRow.id);
            this.activeSessions.delete(sessionId);
            if (entry.busyRequeued) {
              const retry = setTimeout(() => { if (this.accepting) void this.pump(); }, 500);
              retry.unref?.();
            } else {
              void this.pump();
            }
          });
      }
    } finally {
      this.pumping = false;
    }
  }

  /** Recompute and persist visible pause reasons for owner tasks. */
  refreshTaskPauseReasons(): Map<string, string | null> {
    const db = getDb();
    const result = new Map<string, string | null>();
    const ownerTasks = db.prepare('SELECT * FROM cron_tasks WHERE owner_session_id IS NOT NULL').all() as Record<string, unknown>[];
    for (const row of ownerTasks) {
      const reason = computeOwnerPauseReason(taskRowBinding(row));
      result.set(String(row.id), reason);
      const stored = (row.owner_pause_reason as string | null) ?? null;
      if (reason !== stored) {
        db.prepare('UPDATE cron_tasks SET owner_pause_reason = ? WHERE id = ?').run(reason, row.id);
        try { broadcastCronTaskChanged({ ...mapTask(row), ownerPauseReason: reason }); } catch { /* WS optional */ }
      }
    }
    return result;
  }

  /** Confirm handoff and, only then, record covered window time on the task. */
  confirmHandoff(executionId: string, claimEpoch?: number, info: { generationId?: string | null; messageReceipt?: string | null } = {}): boolean {
    const db = getDb();
    return db.transaction(() => {
      const row = this.getExecution(executionId);
      if (!row || row.window_state !== 'claimed' || (row.status !== 'pending' && row.status !== 'running')) return false;
      if (claimEpoch !== undefined && row.claim_epoch !== claimEpoch) return false;
      const now = this.now();
      const wasConfirmed = row.handoff_confirmed_at !== null;
      const updated = db.prepare(`UPDATE cron_executions
        SET handoff_confirmed_at = COALESCE(handoff_confirmed_at, ?),
            generation_id = COALESCE(?, generation_id),
            message_receipt = COALESCE(?, message_receipt),
            status = CASE WHEN status = 'pending' THEN 'running' ELSE status END
        WHERE id = ? AND window_state = 'claimed' AND status IN ('pending','running')`)
        .run(now, info.generationId ?? null, info.messageReceipt ?? null, executionId);
      if (updated.changes !== 1) return false;
      if (!wasConfirmed && row.window_end_at !== null) {
        db.prepare(`UPDATE cron_tasks SET last_confirmed_fire_at = MAX(COALESCE(last_confirmed_fire_at, 0), ?) WHERE id = ?`)
          .run(row.window_end_at, row.cron_task_id);
      }
      db.prepare('UPDATE cron_tasks SET enabled = 0 WHERE id = ? AND one_shot = 1').run(row.cron_task_id);
      return true;
    })();
  }

  /**
   * Precise stop by execution id (+ optional claim epoch / chat generation id).
   * Unclaimed windows are withdrawn in place; claimed generations are aborted
   * through interruptGeneration (no interruptOrLatch / user-stop latch).
   */
  cancelExecution(
    executionId: string,
    opts: { claimEpoch?: number; generationId?: string; reason?: string } = {},
  ): { cancelled: boolean; sessionId?: string | null; generationId?: string | null } {
    const db = getDb();
    const outcome = db.transaction(() => {
      const row = this.getExecution(executionId);
      if (!row) return { cancelled: false };
      if (opts.claimEpoch !== undefined && opts.claimEpoch !== row.claim_epoch) return { cancelled: false };
      // An explicit generationId must strictly match the bound generation (never
      // treat an unbound row as matching). Omit generationId to cancel by execution id.
      if (opts.generationId !== undefined && opts.generationId !== row.generation_id) return { cancelled: false };
      if (TERMINAL_SQL.includes(`'${row.status}'`)) return { cancelled: false };

      const now = this.now();
      // Closing the window + terminal status revokes late registration CAS;
      // keep claim_epoch so the shared epoch+session generation lookup below
      // still matches and aborts only this claim's exact generation.
      const updated = db.prepare(`UPDATE cron_executions
        SET status = 'interrupted', error = ?, completed_at = ?, window_state = 'closed'
        WHERE id = ? AND status IN ('pending','running')`)
        .run(opts.reason ?? 'Cancelled by user', sqlNow(now), executionId);
      if (updated.changes !== 1) return { cancelled: false };
      if (row.cron_task_id) {
        db.prepare('UPDATE cron_tasks SET enabled = 0 WHERE id = ? AND one_shot = 1').run(row.cron_task_id);
      }
      return { cancelled: true, sessionId: row.session_id, generationId: row.generation_id, claimEpoch: row.claim_epoch };
    }).immediate();

    if (!outcome.cancelled) return outcome;
    const active = this.activeRuns.get(executionId);
    if (active) active.controller.abort(opts.reason ?? 'Cancelled by user');
    if (outcome.sessionId) {
      this.interruptBoundGeneration(executionId, outcome.claimEpoch, outcome.sessionId);
    }
    return { cancelled: true, sessionId: outcome.sessionId, generationId: outcome.generationId };
  }

  async waitForExecution(executionId: string, timeoutMs = 60_000): Promise<OwnerExecutionRecord | undefined> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const row = this.getExecution(executionId);
      if (row && TERMINAL_SQL.includes(`'${row.status}'`)) return row;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return this.getExecution(executionId);
  }

  /**
   * Restart recovery by execution id, claim epoch, generation id and message
   * receipt. Never redispatches when registration/delivery evidence exists;
   * only provably unregistered pre-handoff claims are re-queued (same row).
   */
  async recoverOwnedWindows(): Promise<{ requeued: number; reconciled: number; awaitingEvidence: number }> {
    const db = getDb();
    const claimed = db.prepare(`SELECT * FROM cron_executions
      WHERE window_state = 'claimed' AND status IN ('pending','running')`).all() as OwnerExecutionRecord[];
    let requeued = 0;
    let reconciled = 0;
    let awaitingEvidence = 0;

    for (const row of claimed) {
      const taskRow = db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(row.cron_task_id) as Record<string, unknown> | undefined;
      if (taskRow) {
        const reason = computeOwnerPauseReason(taskRowBinding(taskRow));
        if (reason) db.prepare('UPDATE cron_tasks SET owner_pause_reason = ? WHERE id = ?').run(reason, taskRow.id);
      }
      let generationId = row.generation_id;
      const receiptKey = row.message_receipt ?? row.input_client_message_id;
      if (!generationId && receiptKey && row.session_id) {
        const recovery = db.prepare('SELECT generation_id FROM session_input_recovery WHERE app_session_id = ? AND client_message_id = ? ORDER BY rowid DESC LIMIT 1')
          .get(row.session_id, receiptKey) as { generation_id: string } | undefined;
        if (recovery) generationId = recovery.generation_id;
      }

      if (!generationId) {
        if (row.handoff_confirmed_at !== null || row.message_receipt !== null) {
          // Handoff or receipt evidence exists without a generation id: never redispatch.
          awaitingEvidence++;
          continue;
        }
        if (requeueClaimedWindowToReady(db, row.id, { requireNoHandoffEvidence: true })) requeued++;
        continue;
      }

      const gen = row.session_id
        ? db.prepare('SELECT generation_id FROM stream_generations WHERE session_id = ? AND generation_id = ?').get(row.session_id, generationId)
        : undefined;
      if (!gen) {
        // A generation binding/receipt was recorded, but its generation row is
        // unavailable: delivery cannot be disproven -> keep awaiting evidence.
        awaitingEvidence++;
        continue;
      }

      if (row.generation_id !== generationId) {
        db.prepare('UPDATE cron_executions SET generation_id = ? WHERE id = ?').run(generationId, row.id);
      }
      if (row.handoff_confirmed_at === null) {
        db.prepare(`UPDATE cron_executions SET handoff_confirmed_at = COALESCE(handoff_confirmed_at, ?), status = 'running' WHERE id = ?`)
          .run(this.now(), row.id);
      }
      reconcileCronExecutionOutcome(row.id);
      reconciled++;
    }

    if (this.accepting) await this.pump();
    return { requeued, reconciled, awaitingEvidence };
  }

  async stop(drainMs = 1500): Promise<void> {
    this.accepting = false;
    const graceMs = this.options.shutdownReceiptGraceMs !== undefined
      ? Math.max(0, this.options.shutdownReceiptGraceMs)
      : (drainMs > 0 ? Math.min(1500, drainMs) : 0);

    // Runs already holding a local generation/handoff/receipt belong to an
    // accepted turn: abort immediately and never redispatch. Runs with no such
    // evidence may be waiting for the chat route's pre-start shutdown 503, so
    // leave them un-aborted for a bounded grace window to parse and requeue.
    const graceEntries: ActiveRun[] = [];
    for (const entry of [...this.activeRuns.values()]) {
      if (this.hasLocalHandoffEvidence(entry.executionId, entry.claimEpoch)) {
        entry.controller.abort('Cron runtime stopped');
        this.interruptBoundGeneration(entry.executionId, entry.claimEpoch, entry.sessionId);
      } else {
        graceEntries.push(entry);
      }
    }
    if (graceEntries.length > 0 && graceMs > 0) {
      await Promise.race([
        Promise.allSettled(graceEntries.map((entry) => entry.promise)),
        new Promise((resolve) => setTimeout(resolve, graceMs)),
      ]);
    }
    for (const entry of graceEntries) {
      // Settled/requeued entries are removed from activeRuns; only still-open
      // claims are aborted and closed after the grace deadline.
      if (this.activeRuns.get(entry.executionId) !== entry) continue;
      entry.controller.abort('Cron runtime stopped');
      this.interruptBoundGeneration(entry.executionId, entry.claimEpoch, entry.sessionId);
    }
    for (const entry of [...this.activeRuns.values()]) {
      this.closeExecutionIfOpen(entry.executionId, 'interrupted', 'Cron runtime stopped', undefined, entry.claimEpoch);
    }
  }

  private hasLocalHandoffEvidence(executionId: string, claimEpoch: number): boolean {
    return !!getDb().prepare(`SELECT 1 FROM cron_executions
      WHERE id = ? AND claim_epoch = ? AND window_state = 'claimed'
        AND (generation_id IS NOT NULL OR handoff_confirmed_at IS NOT NULL OR message_receipt IS NOT NULL)`)
      .get(executionId, claimEpoch);
  }

  private confirmBoundHandoff = (claimEpoch: number, executionId: string, info?: { generationId?: string | null; messageReceipt?: string | null }): boolean =>
    this.confirmHandoff(executionId, claimEpoch, info);

  private async runClaimed(initialRow: OwnerExecutionRecord, task: OwnerCronTask, entry: ActiveRun): Promise<void> {
    const { id: executionId, claim_epoch: claimEpoch, coalesced_count: coalescedCount, session_id: sessionId } = initialRow;
    const runCtx: OwnerCronRunContext = {
      executionId,
      task,
      sessionId: sessionId!,
      claimEpoch,
      coalescedCount: coalescedCount ?? 1,
      scheduledStart: initialRow.window_start_at,
      scheduledEnd: initialRow.window_end_at,
      isManual: initialRow.scheduled_fire_time === null,
      clientMessageId: initialRow.input_client_message_id ?? `temp-${crypto.randomUUID()}`,
      signal: entry.controller.signal,
      fetchImpl: this.options.fetchImpl,
      baseUrl: this.options.baseUrl,
      getBoundGenerationId: () => this.getBoundGenerationForClaim(executionId, claimEpoch, sessionId!),
      confirmHandoff: (info) => this.confirmBoundHandoff(claimEpoch, executionId, info),
      isClaimCurrent: () => {
        const current = this.getExecution(executionId);
        return !!current && current.claim_epoch === claimEpoch && current.session_id === sessionId
          && current.window_state === 'claimed'
          && (current.status === 'pending' || current.status === 'running');
      },
    };

    const timer = setTimeout(() => {
      entry.timedOut = true;
      // Stop the exact bound generation from DB by executionId + claimEpoch even
      // if the HTTP handoff response is still pending.
      this.interruptBoundGeneration(executionId, claimEpoch, sessionId!);
      entry.controller.abort('Cron execution timed out');
    }, this.timeoutMs);
    timer.unref?.();

    let onAbort: (() => void) | undefined;
    try {
      const runPromise = Promise.resolve().then(() => {
        // A cancel/requeue can land synchronously right after pump() claims the
        // row and before this microtask starts; never enter the executor then.
        if (entry.controller.signal.aborted || !runCtx.isClaimCurrent()) {
          return undefined;
        }
        // Shutdown gate re-check after claim but before any HTTP handoff: the
        // exact CronShutdownNotStartedError path below returns it to ready.
        if (isShutdownBlocked()) throw new CronShutdownNotStartedError('Shutdown gate closed before Cron handoff');
        // Final account/binding preflight right before the executor actually starts.
        const preflightRow = getDb().prepare('SELECT * FROM cron_tasks WHERE id = ?').get(task.id) as Record<string, unknown> | undefined;
        const preflightReason = preflightRow ? computeOwnerPauseReason(taskRowBinding(preflightRow)) : null;
        if (preflightReason) {
          if (preflightRow) {
            getDb().prepare('UPDATE cron_tasks SET owner_pause_reason = ? WHERE id = ?').run(preflightReason, task.id);
          }
          throw Object.assign(new Error(preflightReason), { code: 'CRON_BINDING_PAUSED' });
        }
        return this.ownerExecutor(runCtx);
      });
      void runPromise.catch(() => { /* observed by race below or after abort */ });
      const abortPromise = new Promise<never>((_, reject) => {
        onAbort = () => reject(Object.assign(
          new Error(String(entry.controller.signal.reason ?? 'Cron execution aborted')),
          { name: entry.timedOut ? 'TimeoutError' : 'AbortError' },
        ));
        if (entry.controller.signal.aborted) onAbort();
        else entry.controller.signal.addEventListener('abort', onAbort, { once: true });
      });
      const result = await Promise.race([runPromise, abortPromise]);
      if (!this.confirmBoundHandoff(claimEpoch, executionId, {})) return;
      this.closeExecutionIfOpen(executionId, 'succeeded', null, result?.output, claimEpoch);
    } catch (error) {
      if (error instanceof CronShutdownNotStartedError) {
        // Exact 503 SHUTDOWN_IN_PROGRESS with started=false & retryable=true:
        // return the same execution id to ready (with normal merge semantics)
        // only if local state still has zero generation/handoff/receipt proof.
        // Any handoff or generation evidence falls through without redispatch.
        if (!entry.timedOut && requeueClaimedWindowToReady(getDb(), executionId, {
          expectedClaimEpoch: claimEpoch,
          requireNoHandoffEvidence: true,
        })) return;
      }
      if (error instanceof CronSessionBusyError) {
        entry.busyRequeued = true;
        // Requeue without consuming or failing the window while the user is busy;
        // pending scheduled windows merge into this row (manual rows stay isolated).
        requeueClaimedWindowToReady(getDb(), executionId, { expectedClaimEpoch: claimEpoch });
        return;
      }
      const errorCode = (error as { code?: string } | null)?.code;
      if (errorCode === 'CRON_ACCOUNT_CHANGED' || errorCode === 'CRON_BINDING_PAUSED') {
        // Pre-handoff account/binding switch: return to ready (merging pending
        // scheduled windows) and persist the current pause reason.
        const db = getDb();
        requeueClaimedWindowToReady(db, executionId, { expectedClaimEpoch: claimEpoch });
        const taskRow = db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(task.id) as Record<string, unknown> | undefined;
        const reason = taskRow ? computeOwnerPauseReason(taskRowBinding(taskRow)) : null;
        if (reason) db.prepare('UPDATE cron_tasks SET owner_pause_reason = ? WHERE id = ?').run(reason, task.id);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (entry.timedOut) {
        this.closeExecutionIfOpen(executionId, 'timeout', message || 'Execution timed out', undefined, claimEpoch);
      } else if (entry.controller.signal.aborted || error instanceof CronStoppedError || (error as { name?: string } | null)?.name === 'AbortError') {
        this.closeExecutionIfOpen(executionId, 'interrupted', message, undefined, claimEpoch);
      } else {
        this.closeExecutionIfOpen(executionId, 'failed', message, undefined, claimEpoch);
      }
    } finally {
      if (onAbort) entry.controller.signal.removeEventListener('abort', onAbort);
      clearTimeout(timer);
    }
  }

  private getBoundGenerationForClaim(executionId: string, claimEpoch: number, sessionId: string): string | null {
    const row = this.getExecution(executionId);
    if (!row || row.claim_epoch !== claimEpoch || row.session_id !== sessionId) return null;
    return row.generation_id ?? null;
  }

  private interruptBoundGeneration(executionId: string, claimEpoch: number, sessionId: string): boolean {
    const generationId = this.getBoundGenerationForClaim(executionId, claimEpoch, sessionId);
    if (!generationId) return false;
    getStreamRegistry().interruptGeneration(sessionId, generationId);
    return true;
  }

  private closeExecutionIfOpen(
    executionId: string,
    status: 'succeeded' | 'failed' | 'interrupted' | 'timeout',
    error: string | null,
    output?: string,
    claimEpoch?: number,
  ): void {
    const epochClause = claimEpoch !== undefined ? ' AND claim_epoch = ?' : '';
    const params: Array<string | number | null> = [status, output ?? null, error, sqlNow(this.now()), executionId];
    if (claimEpoch !== undefined) params.push(claimEpoch);
    getDb().prepare(`UPDATE cron_executions
      SET status = ?, output = COALESCE(?, output), error = ?, completed_at = COALESCE(completed_at, ?), window_state = 'closed'
      WHERE id = ? AND window_state = 'claimed' AND status IN ('pending','running')${epochClause}`).run(...params);
  }
}

function taskRowBinding(row: Record<string, unknown>) {
  return {
    owner_session_id: (row.owner_session_id as string | null) ?? null,
    owner_account_id: (row.owner_account_id as string | null) ?? null,
    owner_workspace: (row.owner_workspace as string | null) ?? null,
  };
}
