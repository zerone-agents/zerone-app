import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';

export type ShutdownIntent = 'quit' | 'restart' | 'update_install';

export type ShutdownBatchStatus =
  | 'intent_persisted'
  | 'draining'
  | 'completed'
  | 'degraded'
  | 'failed_persist'
  | 'aborted'
  | 'consumed';

export type ShutdownUserDecision =
  | 'approved'
  | 'vetoed'
  | 'ineligible'
  | 'unconfirmed_after_prompt';

export type ShutdownDrainStatus =
  | 'pending'
  | 'drained_with_proof'
  | 'already_user_cancelled'
  | 'drain_timeout'
  | 'persist_failed'
  | 'ineligible_after_verify';

export type ShutdownConsumeStatus =
  | 'pending'
  | 'consumed'
  | 'skipped_vetoed'
  | 'skipped_drain_timeout'
  | 'skipped_version_unchanged'
  | 'skipped_budget_exhausted'
  | 'skipped_ineligible'
  | 'failed';

export const SHUTDOWN_INTENT_PRIORITY: Record<ShutdownIntent, number> = {
  quit: 1,
  restart: 2,
  update_install: 3,
};

export const DEFAULT_SHUTDOWN_BATCH_TTL_MS = 10 * 60 * 1000;

export interface AppBootStateRow {
  id: number;
  current_boot_id: string;
  prev_boot_id: string | null;
  started_at: number;
}

export interface ShutdownBatchRow {
  batch_seq: number;
  shutdown_id: string;
  boot_id: string;
  intent: ShutdownIntent;
  source: string;
  from_version: string;
  status: ShutdownBatchStatus;
  activated: number;
  global_auto_resume: number;
  account_key?: string | null;
  created_at: number;
  updated_at: number;
  expires_at: number;
}

export interface ShutdownBatchItemRow {
  shutdown_id: string;
  process_id: string;
  session_id: string;
  generation_id: string;
  user_decision: ShutdownUserDecision;
  drain_status: ShutdownDrainStatus;
  has_durable_proof: number;
  proof_detail_json: string | null;
  consume_status: ShutdownConsumeStatus;
  consumed_at: number | null;
  updated_at: number;
}

const globalIdentity = globalThis as typeof globalThis & {
  __zerone_process_identity_v1__?: string;
};

/** Stable identity for this server process instance (`pid:instanceId`). */
export function getProcessIdentity(): string {
  if (!globalIdentity.__zerone_process_identity_v1__) {
    globalIdentity.__zerone_process_identity_v1__ = `${process.pid}:${randomUUID().slice(0, 8)}`;
  }
  return globalIdentity.__zerone_process_identity_v1__;
}

/**
 * Atomically rotate boot state on startup. Consumption MUST only proceed when
 * rotation succeeded and the consumer verifies it is still `current_boot_id`.
 */
export function rotateAppBootState(
  db: Database.Database,
  newBootId: string = randomUUID(),
  startedAt: number = Date.now(),
): AppBootStateRow {
  const tx = db.transaction(() => {
    const existing = db.prepare('SELECT current_boot_id FROM app_boot_state WHERE id = 1')
      .get() as { current_boot_id: string } | undefined;
    const prevBootId = existing?.current_boot_id ?? null;
    if (existing) {
      db.prepare('UPDATE app_boot_state SET prev_boot_id = ?, current_boot_id = ?, started_at = ? WHERE id = 1')
        .run(prevBootId, newBootId, startedAt);
    } else {
      db.prepare('INSERT INTO app_boot_state (id, current_boot_id, prev_boot_id, started_at) VALUES (1, ?, NULL, ?)')
        .run(newBootId, startedAt);
    }
    return {
      id: 1,
      current_boot_id: newBootId,
      prev_boot_id: prevBootId,
      started_at: startedAt,
    };
  });
  return tx.immediate();
}

export function getAppBootState(db: Database.Database): AppBootStateRow | undefined {
  return db.prepare('SELECT * FROM app_boot_state WHERE id = 1').get() as AppBootStateRow | undefined;
}

export interface PersistShutdownBatchInput {
  shutdownId: string;
  bootId: string;
  intent: ShutdownIntent;
  source: string;
  fromVersion: string;
  globalAutoResume: boolean;
  accountKey?: string | null;
  items: Array<{
    processId: string;
    sessionId: string;
    generationId: string;
    userDecision: ShutdownUserDecision;
  }>;
  now?: number;
  ttlMs?: number;
}

function initialConsumeStatusForDecision(decision: ShutdownUserDecision): ShutdownConsumeStatus {
  if (decision === 'approved') return 'pending';
  if (decision === 'vetoed') return 'skipped_vetoed';
  return 'skipped_ineligible';
}

/**
 * Persist shutdown intent and user decisions (including vetoes) BEFORE any
 * interruption begins. Batch always starts with `activated = 0` so a failed
 * intent upgrade can never silently leave an old restart authorization active.
 */
export function persistShutdownBatch(
  db: Database.Database,
  input: PersistShutdownBatchInput,
): ShutdownBatchRow {
  const now = input.now ?? Date.now();
  const expiresAt = now + (input.ttlMs ?? DEFAULT_SHUTDOWN_BATCH_TTL_MS);
  const tx = db.transaction(() => {
    const currentBoot = getAppBootState(db);
    if (!currentBoot || currentBoot.current_boot_id !== input.bootId) {
      throw new Error('Boot identity mismatch: refusing to persist batch under stale or foreign boot_id');
    }
    db.prepare(`INSERT INTO shutdown_batches
      (shutdown_id, boot_id, intent, source, from_version, status, activated, global_auto_resume, account_key, created_at, updated_at, expires_at)
      VALUES (?, ?, ?, ?, ?, 'intent_persisted', 0, ?, ?, ?, ?, ?)`)
      .run(
        input.shutdownId,
        input.bootId,
        input.intent,
        input.source,
        input.fromVersion,
        input.globalAutoResume ? 1 : 0,
        input.accountKey ?? null,
        now,
        now,
        expiresAt,
      );
    const insertItem = db.prepare(`INSERT INTO shutdown_batch_items
      (shutdown_id, process_id, session_id, generation_id, user_decision, drain_status, has_durable_proof, proof_detail_json, consume_status, consumed_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'pending', 0, NULL, ?, NULL, ?)`);
    for (const item of input.items) {
      insertItem.run(
        input.shutdownId,
        item.processId,
        item.sessionId,
        item.generationId,
        item.userDecision,
        initialConsumeStatusForDecision(item.userDecision),
        now,
      );
    }
    return db.prepare('SELECT * FROM shutdown_batches WHERE shutdown_id = ?')
      .get(input.shutdownId) as ShutdownBatchRow;
  });
  return tx.immediate();
}

export function markBatchDraining(db: Database.Database, shutdownId: string, now = Date.now()): void {
  db.prepare(`UPDATE shutdown_batches SET status = 'draining', updated_at = ?
    WHERE shutdown_id = ? AND status = 'intent_persisted'`)
    .run(now, shutdownId);
}

/**
 * Upgrade batch intent only while unactivated (`activated = 0`) and strictly
 * monotonically (`quit < restart < update_install`).
 */
export function upgradeShutdownBatchIntent(
  db: Database.Database,
  shutdownId: string,
  nextIntent: ShutdownIntent,
  fromVersion: string,
  now = Date.now(),
): { updated: boolean; batch?: ShutdownBatchRow } {
  const tx = db.transaction(() => {
    const row = db.prepare('SELECT * FROM shutdown_batches WHERE shutdown_id = ?')
      .get(shutdownId) as ShutdownBatchRow | undefined;
    if (!row || row.activated === 1) return { updated: false, batch: row };
    if (SHUTDOWN_INTENT_PRIORITY[nextIntent] <= SHUTDOWN_INTENT_PRIORITY[row.intent]) {
      return { updated: true, batch: row };
    }
    const result = db.prepare(`UPDATE shutdown_batches
      SET intent = ?, from_version = ?, updated_at = ?
      WHERE shutdown_id = ? AND activated = 0`)
      .run(nextIntent, fromVersion, now, shutdownId);
    const latest = db.prepare('SELECT * FROM shutdown_batches WHERE shutdown_id = ?')
      .get(shutdownId) as ShutdownBatchRow | undefined;
    return { updated: result.changes === 1, batch: latest };
  });
  return tx.immediate();
}

export interface RecordDrainResultInput {
  shutdownId: string;
  processId: string;
  sessionId: string;
  generationId: string;
  drainStatus: Exclude<ShutdownDrainStatus, 'pending'>;
  hasDurableProof: boolean;
  proofDetail?: Record<string, unknown> | null;
  now?: number;
}

/**
 * Record per-generation drain outcome using one-way CAS (`WHERE drain_status='pending'`).
 * NEVER overwrites `user_decision` (e.g., `vetoed` stays `vetoed`), and marks
 * non-recoverable drain outcomes as `skipped_*` so they never stay `pending`.
 */
export function recordShutdownItemDrainResult(
  db: Database.Database,
  input: RecordDrainResultInput,
): boolean {
  const now = input.now ?? Date.now();
  const tx = db.transaction(() => {
    const row = db.prepare(`SELECT user_decision, consume_status FROM shutdown_batch_items
      WHERE shutdown_id = ? AND process_id = ? AND session_id = ? AND generation_id = ? AND drain_status = 'pending'`)
      .get(input.shutdownId, input.processId, input.sessionId, input.generationId) as
      { user_decision: ShutdownUserDecision; consume_status: ShutdownConsumeStatus } | undefined;
    if (!row) return false;

    let nextConsumeStatus = row.consume_status;
    if (row.consume_status === 'pending') {
      if (input.drainStatus === 'drain_timeout' || input.drainStatus === 'persist_failed') {
        nextConsumeStatus = 'skipped_drain_timeout';
      } else if (input.drainStatus === 'already_user_cancelled' || input.drainStatus === 'ineligible_after_verify' || !input.hasDurableProof) {
        nextConsumeStatus = 'skipped_ineligible';
      }
    }

    const result = db.prepare(`UPDATE shutdown_batch_items
      SET drain_status = ?, has_durable_proof = ?, proof_detail_json = ?, consume_status = ?, updated_at = ?
      WHERE shutdown_id = ? AND process_id = ? AND session_id = ? AND generation_id = ? AND drain_status = 'pending'`)
      .run(
        input.drainStatus,
        input.hasDurableProof ? 1 : 0,
        input.proofDetail ? JSON.stringify(input.proofDetail) : null,
        nextConsumeStatus,
        now,
        input.shutdownId,
        input.processId,
        input.sessionId,
        input.generationId,
      );
    return result.changes === 1;
  });
  return tx.immediate();
}

/**
 * Freeze and activate the batch ONLY after draining completes and final action
 * is consistent. Failure leaves `activated = 0` so no stale intent can fire.
 */
export function activateShutdownBatch(
  db: Database.Database,
  shutdownId: string,
  status: 'completed' | 'degraded',
  now = Date.now(),
  expectedBootId?: string,
): boolean {
  const tx = db.transaction(() => {
    if (expectedBootId !== undefined) {
      const currentBoot = getAppBootState(db);
      if (!currentBoot || currentBoot.current_boot_id !== expectedBootId) {
        return false;
      }
    }
    const result = db.prepare(`UPDATE shutdown_batches
      SET status = ?, activated = 1, updated_at = ?
      WHERE shutdown_id = ? AND activated = 0 AND status IN ('intent_persisted', 'draining')
        ${expectedBootId !== undefined ? 'AND boot_id = ?' : ''}`)
      .run(...(expectedBootId !== undefined ? [status, now, shutdownId, expectedBootId] : [status, now, shutdownId]));
    return result.changes === 1;
  });
  return tx.immediate();
}

export function markBatchFailedPersist(db: Database.Database, shutdownId: string, now = Date.now()): void {
  db.prepare(`UPDATE shutdown_batches
    SET status = 'failed_persist', activated = 0, global_auto_resume = 0, updated_at = ?
    WHERE shutdown_id = ? AND activated = 0`)
    .run(now, shutdownId);
}

/**
 * Return the latest batch ONLY if it matches the adjacent `prev_boot_id`,
 * is activated, has `global_auto_resume = 1`, is unexpired, and is consumable.
 */
export function getEligibleAdjacentShutdownBatch(
  db: Database.Database,
  expectedCurrentBootId: string,
  now = Date.now(),
): ShutdownBatchRow | null {
  const boot = getAppBootState(db);
  if (!boot || boot.current_boot_id !== expectedCurrentBootId || !boot.prev_boot_id) {
    return null;
  }
  const latest = db.prepare('SELECT * FROM shutdown_batches ORDER BY batch_seq DESC LIMIT 1')
    .get() as ShutdownBatchRow | undefined;
  if (!latest) return null;
  if (latest.boot_id !== boot.prev_boot_id) return null;
  if (latest.activated !== 1) return null;
  if (latest.global_auto_resume !== 1) return null;
  if (latest.expires_at <= now) return null;
  if (latest.status !== 'completed' && latest.status !== 'degraded') return null;
  return latest;
}

export function listShutdownBatchItems(db: Database.Database, shutdownId: string): ShutdownBatchItemRow[] {
  return db.prepare(`SELECT * FROM shutdown_batch_items WHERE shutdown_id = ?
    ORDER BY session_id ASC, generation_id ASC`)
    .all(shutdownId) as ShutdownBatchItemRow[];
}

export function markBatchItemConsumeStatus(
  db: Database.Database,
  key: { shutdownId: string; processId: string; sessionId: string; generationId: string },
  consumeStatus: Exclude<ShutdownConsumeStatus, 'pending'>,
  now = Date.now(),
): boolean {
  const result = db.prepare(`UPDATE shutdown_batch_items
    SET consume_status = ?, consumed_at = ?, updated_at = ?
    WHERE shutdown_id = ? AND process_id = ? AND session_id = ? AND generation_id = ? AND consume_status = 'pending'`)
    .run(consumeStatus, now, now, key.shutdownId, key.processId, key.sessionId, key.generationId);
  return result.changes === 1;
}

/** Converge batch to `consumed` ONLY once every item has left `pending`. */
export function finalizeBatchIfAllConsumed(db: Database.Database, shutdownId: string, now = Date.now()): boolean {
  const remaining = db.prepare(`SELECT 1 FROM shutdown_batch_items
    WHERE shutdown_id = ? AND consume_status = 'pending' LIMIT 1`)
    .get(shutdownId);
  if (remaining) return false;
  const result = db.prepare(`UPDATE shutdown_batches
    SET status = 'consumed', updated_at = ?
    WHERE shutdown_id = ? AND status IN ('completed', 'degraded')`)
    .run(now, shutdownId);
  return result.changes === 1;
}
