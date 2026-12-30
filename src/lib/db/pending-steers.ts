import type Database from 'better-sqlite3';

export type PendingSteerState = 'pending' | 'delivered' | 'withdrawn';

export interface PendingSteerRow {
  session_id: string;
  item_id: string;
  generation_id: string | null;
  state: PendingSteerState;
  created_at: number;
  updated_at: number;
  delivered_generation_id: string | null;
}

function validItemId(itemId: string | null | undefined): itemId is string {
  return typeof itemId === 'string' && itemId.trim().length > 0 && itemId.length <= 200;
}

function targetGeneration(
  db: Database.Database,
  sessionId: string,
  generationId: string | null | undefined,
): string | null {
  if (!generationId) return null;
  const row = db.prepare(`SELECT 1 FROM stream_generations
    WHERE session_id=? AND generation_id=? AND state='running'
      AND interrupted_at IS NULL AND commit_token IS NULL`).get(sessionId, generationId);
  return row ? generationId : null;
}

/** Recompute every generation's legacy pending_steer counter from durable per-item rows. */
export function recountPendingSteerInTransaction(db: Database.Database, sessionId: string): void {
  const generations = db.prepare(`SELECT generation_id, pending_steer FROM stream_generations
    WHERE session_id=?`).all(sessionId) as Array<{ generation_id: string; pending_steer: number }>;
  if (generations.length === 0) return;
  const count = db.prepare(`SELECT COUNT(*) FROM session_pending_steers
    WHERE session_id=? AND generation_id=? AND state='pending'`);
  const update = db.prepare(`UPDATE stream_generations SET pending_steer=?
    WHERE session_id=? AND generation_id=? AND pending_steer!=?`);
  for (const generation of generations) {
    const next = Number(count.pluck().get(sessionId, generation.generation_id) ?? 0);
    if (next !== Number(generation.pending_steer ?? 0)) {
      update.run(next, sessionId, generation.generation_id, next);
    }
  }
}

export function acceptPendingSteerInTransaction(
  db: Database.Database,
  sessionId: string,
  itemId: string,
  generationId: string | null | undefined,
  now = Date.now(),
): boolean {
  if (!validItemId(itemId)) return false;
  const existing = db.prepare(`SELECT state FROM session_pending_steers
    WHERE session_id=? AND item_id=?`).get(sessionId, itemId) as { state: PendingSteerState } | undefined;
  if (existing) return existing.state === 'pending';
  const boundGenerationId = targetGeneration(db, sessionId, generationId);
  db.prepare(`INSERT INTO session_pending_steers
    (session_id, item_id, generation_id, state, created_at, updated_at, delivered_generation_id)
    VALUES (?, ?, ?, 'pending', ?, ?, NULL)`)
    .run(sessionId, itemId, boundGenerationId, now, now);
  if (boundGenerationId) recountPendingSteerInTransaction(db, sessionId);
  return true;
}

export function withdrawPendingSteerInTransaction(
  db: Database.Database,
  sessionId: string,
  itemId: string,
  now = Date.now(),
): PendingSteerRow | undefined {
  if (!validItemId(itemId)) return undefined;
  const row = db.prepare(`SELECT * FROM session_pending_steers
    WHERE session_id=? AND item_id=?`).get(sessionId, itemId) as PendingSteerRow | undefined;
  if (!row) {
    // Cancellation may arrive before the original /steer acceptance commits.
    // Persist a tombstone in the same serialized write order so a late accept
    // or /chat delivery for this itemId cannot resurrect a pending steer.
    if (!db.prepare('SELECT 1 FROM chat_sessions WHERE id=?').get(sessionId)) return undefined;
    db.prepare(`INSERT INTO session_pending_steers
      (session_id, item_id, generation_id, state, created_at, updated_at, delivered_generation_id)
      VALUES (?, ?, NULL, 'withdrawn', ?, ?, NULL)`).run(sessionId, itemId, now, now);
    return undefined;
  }
  if (row.state !== 'pending') return undefined;
  db.prepare(`UPDATE session_pending_steers SET state='withdrawn', updated_at=?
    WHERE session_id=? AND item_id=? AND state='pending'`).run(now, sessionId, itemId);
  recountPendingSteerInTransaction(db, sessionId);
  return row;
}

export function getPendingSteerInTransaction(
  db: Database.Database,
  sessionId: string,
  itemId: string,
): PendingSteerRow | undefined {
  if (!validItemId(itemId)) return undefined;
  return db.prepare(`SELECT * FROM session_pending_steers
    WHERE session_id=? AND item_id=?`).get(sessionId, itemId) as PendingSteerRow | undefined;
}

export function deliverPendingSteerInTransaction(
  db: Database.Database,
  sessionId: string,
  itemId: string,
  generationId: string,
  now = Date.now(),
): boolean {
  if (!validItemId(itemId)) return false;
  const row = db.prepare(`SELECT 1 FROM session_pending_steers
    WHERE session_id=? AND item_id=? AND state='pending'`).get(sessionId, itemId);
  if (!row) return false;
  const result = db.prepare(`UPDATE session_pending_steers
    SET state='delivered', delivered_generation_id=?, updated_at=?
    WHERE session_id=? AND item_id=? AND state='pending'`).run(generationId, now, sessionId, itemId);
  if (result.changes) recountPendingSteerInTransaction(db, sessionId);
  return result.changes > 0;
}

/**
 * Record durable delivery for any queue item accepted into a generation.
 * Ordinary FIFO items have no steer row yet, so insert a delivered record in
 * the same registration transaction; later cancel/handoff checks then see the
 * real state instead of inventing a withdrawn tombstone.
 */
export function recordQueueItemDeliveredInTransaction(
  db: Database.Database,
  sessionId: string,
  itemId: string,
  generationId: string,
  now = Date.now(),
): boolean {
  if (!validItemId(itemId)) return false;
  const row = db.prepare(`SELECT state FROM session_pending_steers
    WHERE session_id=? AND item_id=?`).get(sessionId, itemId) as { state: PendingSteerState } | undefined;
  if (!row) {
    if (!db.prepare('SELECT 1 FROM chat_sessions WHERE id=?').get(sessionId)) return false;
    db.prepare(`INSERT INTO session_pending_steers
      (session_id, item_id, generation_id, state, created_at, updated_at, delivered_generation_id)
      VALUES (?, ?, ?, 'delivered', ?, ?, ?)`)
      .run(sessionId, itemId, generationId, now, now, generationId);
    return true;
  }
  if (row.state === 'delivered') return true;
  if (row.state !== 'pending') return false;
  const result = db.prepare(`UPDATE session_pending_steers
    SET state='delivered', delivered_generation_id=?, updated_at=?
    WHERE session_id=? AND item_id=? AND state='pending'`)
    .run(generationId, now, sessionId, itemId);
  if (result.changes) recountPendingSteerInTransaction(db, sessionId);
  return result.changes > 0;
}

export function bindUnboundPendingSteersInTransaction(
  db: Database.Database,
  sessionId: string,
  generationId: string,
  now = Date.now(),
): number {
  const result = db.prepare(`UPDATE session_pending_steers
    SET generation_id=?, updated_at=?
    WHERE session_id=? AND state='pending' AND generation_id IS NULL`)
    .run(generationId, now, sessionId);
  if (result.changes) recountPendingSteerInTransaction(db, sessionId);
  return result.changes;
}

export function hasPendingSteerInTransaction(db: Database.Database, sessionId: string): boolean {
  return !!db.prepare(`SELECT 1 FROM session_pending_steers
    WHERE session_id=? AND state='pending' LIMIT 1`).get(sessionId);
}

export function listPendingSteersInTransaction(db: Database.Database, sessionId: string): PendingSteerRow[] {
  return db.prepare(`SELECT * FROM session_pending_steers
    WHERE session_id=? AND state='pending' ORDER BY created_at ASC, rowid ASC`).all(sessionId) as PendingSteerRow[];
}
