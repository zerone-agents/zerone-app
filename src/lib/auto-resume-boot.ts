import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { getDb } from './db/connection';
import { rotateAppBootState, type AppBootStateRow } from './db/shutdown-batches';
import { continueGenerationInternal, type InternalAutoResumeContext } from './auto-resume-internal';

interface BootStateGlobal {
  initialized: boolean;
  rotationSucceeded: boolean;
  bootState: AppBootStateRow | null;
  // Isolated per trusted accountKey so switching B->A or A->B never reuses
  // another account's consumption promise.
  consumePromises: Map<string, Promise<Awaited<ReturnType<typeof continueGenerationInternal>>>>;
}

const g = globalThis as typeof globalThis & {
  __zerone_auto_resume_boot_v2__?: BootStateGlobal;
};

function bootGlobal(): BootStateGlobal {
  if (!g.__zerone_auto_resume_boot_v2__) {
    g.__zerone_auto_resume_boot_v2__ = {
      initialized: false,
      rotationSucceeded: false,
      bootState: null,
      consumePromises: new Map(),
    };
  }
  return g.__zerone_auto_resume_boot_v2__;
}

function bootGapMarkerPath(db: Database.Database): string | null {
  if (db.memory || !db.name || db.name === ':memory:') return null;
  return path.join(path.dirname(db.name), '.zerone-boot-gap');
}

function hasBootGapMarker(db: Database.Database): boolean {
  const marker = bootGapMarkerPath(db);
  if (!marker) return false;
  try {
    return fs.existsSync(marker);
  } catch {
    return false;
  }
}

function clearBootGapMarker(db: Database.Database): void {
  const marker = bootGapMarkerPath(db);
  if (!marker) return;
  try {
    if (fs.existsSync(marker)) fs.unlinkSync(marker);
  } catch {
    // Keep fail-closed if unlink fails; next boot will also see the marker.
  }
}

function recordBootGapBestEffort(db: Database.Database): void {
  // 1. Deactivate any previously activated batch so a later boot C cannot treat
  //    A as adjacent across B's failed rotation (even on in-memory DBs).
  try {
    db.prepare(`UPDATE shutdown_batches SET activated = 0 WHERE activated = 1`).run();
  } catch {
    // DB may be read-only or locked; fall through to file marker.
  }
  // 2. Write a durable gap marker beside file-backed SQLite DBs.
  const marker = bootGapMarkerPath(db);
  if (!marker) return;
  try {
    fs.writeFileSync(marker, String(Date.now()), 'utf-8');
  } catch {
    // best effort
  }
}

/**
 * Single-flight, idempotent boot_id rotation called once per server process.
 * Hot reloads or duplicate route calls reuse the rotated identity rather than
 * double-rotating (which would invalidate the adjacent `prev_boot_id` match).
 * Only sets `rotationSucceeded = true` when THIS instance actually rotated.
 */
export function initializeBootStateOnce(
  db: Database.Database = getDb(),
  newBootId?: string,
): { bootState: AppBootStateRow | null; rotationSucceeded: boolean } {
  const state = bootGlobal();
  if (state.initialized) {
    return { bootState: state.bootState, rotationSucceeded: state.rotationSucceeded };
  }
  state.initialized = true;
  try {
    const gapDetected = hasBootGapMarker(db);
    // Rotate and break adjacency in ONE transaction; only unlink the gap marker
    // AFTER the transaction commits so a crash mid-rotation stays fail-closed.
    const rotated = db.transaction(() => {
      const next = rotateAppBootState(db, newBootId ?? randomUUID());
      if (gapDetected) {
        db.prepare('UPDATE app_boot_state SET prev_boot_id = NULL WHERE id = 1 AND current_boot_id = ?')
          .run(next.current_boot_id);
        next.prev_boot_id = null;
      }
      return next;
    }).immediate();
    if (gapDetected) clearBootGapMarker(db);
    state.bootState = rotated;
    state.rotationSucceeded = true;
    return { bootState: rotated, rotationSucceeded: true };
  } catch {
    recordBootGapBestEffort(db);
    state.bootState = null;
    state.rotationSucceeded = false;
    return { bootState: null, rotationSucceeded: false };
  }
}

export function getInitializedBootState(): { bootState: AppBootStateRow | null; rotationSucceeded: boolean } {
  const state = bootGlobal();
  return { bootState: state.bootState, rotationSucceeded: state.rotationSucceeded };
}

/**
 * Single-flight startup consumption of the adjacent shutdown batch, isolated
 * per `currentAccountKey`. Only caches once a non-empty trusted account key is
 * supplied; switching accounts never shares another account's promise.
 */
export async function consumeAdjacentShutdownBatchOnce(params: {
  db?: Database.Database;
  currentVersion: string;
  currentAccountKey: string | null;
  acquireLockBeforeClaim?: InternalAutoResumeContext['acquireLockBeforeClaim'];
  dispatchReserved?: InternalAutoResumeContext['dispatchReserved'];
}): Promise<Awaited<ReturnType<typeof continueGenerationInternal>>> {
  const db = params.db ?? getDb();
  const { bootState, rotationSucceeded } = initializeBootStateOnce(db);
  if (!rotationSucceeded || !bootState) {
    return { batchId: null, results: [], skippedReason: 'BOOT_ROTATION_NOT_COMPLETED' };
  }

  const accountKey = typeof params.currentAccountKey === 'string' && params.currentAccountKey.length > 0
    ? params.currentAccountKey
    : null;
  if (!accountKey) {
    return { batchId: null, results: [], skippedReason: 'ACCOUNT_MISSING' };
  }

  const state = bootGlobal();
  const cached = state.consumePromises.get(accountKey);
  if (cached) return cached;

  const run = continueGenerationInternal({
    db,
    currentBootId: bootState.current_boot_id,
    bootRotationSucceeded: rotationSucceeded,
    currentVersion: params.currentVersion,
    currentAccountKey: accountKey,
    serviceReady: true,
    acquireLockBeforeClaim: params.acquireLockBeforeClaim,
    dispatchReserved: params.dispatchReserved,
  }).then((result) => {
    // Do not permanently cache a result whose `consumed` bookkeeping failed so
    // a subsequent `/consume` call can reconcile item & batch status cleanly.
    if (result.bookkeepingPending && state.consumePromises.get(accountKey) === run) {
      state.consumePromises.delete(accountKey);
    }
    return result;
  }).catch((error) => {
    // Never cache a rejected promise permanently so a transient SQLite failure
    // can be retried after storage recovers.
    if (state.consumePromises.get(accountKey) === run) {
      state.consumePromises.delete(accountKey);
    }
    throw error;
  });

  state.consumePromises.set(accountKey, run);
  return run;
}

/** Test-only reset helper. Never called in production code paths. */
export function resetAutoResumeBootStateForTests(): void {
  const state = bootGlobal();
  state.initialized = false;
  state.rotationSucceeded = false;
  state.bootState = null;
  state.consumePromises.clear();
}
