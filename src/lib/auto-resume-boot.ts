import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { getDb } from './db/connection';
import { rotateAppBootState, type AppBootStateRow } from './db/shutdown-batches';
import { continueGenerationInternal, type InternalAutoResumeContext } from './auto-resume-internal';

interface BootStateGlobal {
  initialized: boolean;
  rotationSucceeded: boolean;
  bootState: AppBootStateRow | null;
  consumePromise: Promise<Awaited<ReturnType<typeof continueGenerationInternal>>> | null;
}

const g = globalThis as typeof globalThis & {
  __zerone_auto_resume_boot_v1__?: BootStateGlobal;
};

function bootGlobal(): BootStateGlobal {
  if (!g.__zerone_auto_resume_boot_v1__) {
    g.__zerone_auto_resume_boot_v1__ = {
      initialized: false,
      rotationSucceeded: false,
      bootState: null,
      consumePromise: null,
    };
  }
  return g.__zerone_auto_resume_boot_v1__;
}

/**
 * Single-flight, idempotent boot_id rotation called once per server process.
 * Hot reloads or duplicate route calls reuse the rotated identity rather than
 * double-rotating (which would invalidate the adjacent `prev_boot_id` match).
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
    const rotated = rotateAppBootState(db, newBootId ?? randomUUID());
    state.bootState = rotated;
    state.rotationSucceeded = true;
    return { bootState: rotated, rotationSucceeded: true };
  } catch {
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
 * Single-flight startup consumption of the adjacent shutdown batch.
 * Only executes once `initializeBootStateOnce` succeeded AND a non-empty
 * trusted `currentAccountKey` is supplied.
 */
export async function consumeAdjacentShutdownBatchOnce(params: {
  db?: Database.Database;
  currentVersion: string;
  currentAccountKey: string | null;
  dispatchReserved?: InternalAutoResumeContext['dispatchReserved'];
}): Promise<Awaited<ReturnType<typeof continueGenerationInternal>>> {
  const state = bootGlobal();
  if (state.consumePromise) return state.consumePromise;

  const db = params.db ?? getDb();
  const { bootState, rotationSucceeded } = initializeBootStateOnce(db);
  if (!rotationSucceeded || !bootState) {
    return { batchId: null, results: [], skippedReason: 'BOOT_ROTATION_NOT_COMPLETED' };
  }

  const run = continueGenerationInternal({
    db,
    currentBootId: bootState.current_boot_id,
    bootRotationSucceeded: rotationSucceeded,
    currentVersion: params.currentVersion,
    currentAccountKey: params.currentAccountKey,
    serviceReady: true,
    dispatchReserved: params.dispatchReserved,
  });

  // Only cache once an actual signed-in account was evaluated so signing in
  // later during the same boot can still evaluate the adjacent batch once.
  if (typeof params.currentAccountKey === 'string' && params.currentAccountKey.length > 0) {
    state.consumePromise = run;
  }
  return run;
}

/** Test-only reset helper. Never called in production code paths. */
export function resetAutoResumeBootStateForTests(): void {
  const state = bootGlobal();
  state.initialized = false;
  state.rotationSucceeded = false;
  state.bootState = null;
  state.consumePromise = null;
}
