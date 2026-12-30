/**
 * Process-wide shutdown gate shared across Next.js route bundles via `globalThis`.
 * Covers preparation, claim, and dispatch so in-flight requests cannot sneak a
 * new generation into `stream_generations` after shutdown begins.
 */

export type ShutdownGateState = 'open' | 'preparing_shutdown' | 'draining';

export type ShutdownChoiceState =
  | 'preparing'
  | 'awaiting_choice'
  | 'aborted'
  | 'proceeding'
  | 'completed';

export interface ShutdownResponsePayload {
  shutdownId: string;
  processId: string;
  drained: boolean;
  intentPersisted: boolean;
  requiresUserChoice: boolean;
  interruptedSessionIds: string[];
  aborted?: boolean;
  results: Array<{
    processId: string;
    sessionId: string;
    generationId: string;
    userDecision: string;
    drainStatus: string;
    hasDurableProof: boolean;
  }>;
}

interface ShutdownRecord {
  shutdownId: string;
  state: ShutdownChoiceState;
  drainPromise?: Promise<ShutdownResponsePayload>;
  terminalResult?: ShutdownResponsePayload;
}

interface ShutdownGateGlobal {
  state: ShutdownGateState;
  activeShutdownId: string | null;
  records: Map<string, ShutdownRecord>;
}

const g = globalThis as typeof globalThis & {
  __zerone_shutdown_gate_v1__?: ShutdownGateGlobal;
};

function gate(): ShutdownGateGlobal {
  if (!g.__zerone_shutdown_gate_v1__) {
    g.__zerone_shutdown_gate_v1__ = {
      state: 'open',
      activeShutdownId: null,
      records: new Map(),
    };
  }
  return g.__zerone_shutdown_gate_v1__;
}

export function getShutdownGateState(): ShutdownGateState {
  return gate().state;
}

export function isShutdownBlocked(): boolean {
  return gate().state !== 'open';
}

export function getActiveShutdownId(): string | null {
  return gate().activeShutdownId;
}

export function getShutdownTerminalResult(shutdownId: string): ShutdownResponsePayload | undefined {
  const rec = gate().records.get(shutdownId);
  if (!rec) return undefined;
  // ONLY cache terminal states (`aborted` / `completed`).
  if (rec.state === 'aborted' || rec.state === 'completed') {
    return rec.terminalResult;
  }
  return undefined;
}

export function getShutdownChoiceState(shutdownId: string): ShutdownChoiceState | undefined {
  return gate().records.get(shutdownId)?.state;
}

export function beginPreparingShutdown(shutdownId: string): {
  ok: true;
  reusedTerminal?: ShutdownResponsePayload;
  existingDrain?: Promise<ShutdownResponsePayload>;
  state: ShutdownChoiceState;
} | {
  ok: false;
  code: 'SHUTDOWN_ALREADY_ACTIVE';
  activeShutdownId: string;
} {
  const state = gate();
  const existing = state.records.get(shutdownId);
  if (existing) {
    if (existing.state === 'aborted' || existing.state === 'completed') {
      return { ok: true, reusedTerminal: existing.terminalResult, state: existing.state };
    }
    if (existing.state === 'proceeding' && existing.drainPromise) {
      return { ok: true, existingDrain: existing.drainPromise, state: existing.state };
    }
    return { ok: true, state: existing.state };
  }
  if (state.state !== 'open' && state.activeShutdownId && state.activeShutdownId !== shutdownId) {
    return { ok: false, code: 'SHUTDOWN_ALREADY_ACTIVE', activeShutdownId: state.activeShutdownId };
  }
  state.state = 'preparing_shutdown';
  state.activeShutdownId = shutdownId;
  state.records.set(shutdownId, { shutdownId, state: 'preparing' });
  return { ok: true, state: 'preparing' };
}

/** Move to `awaiting_choice`. Intentionally NOT cached as a terminal response. */
export function enterAwaitingChoice(shutdownId: string): boolean {
  const state = gate();
  const rec = state.records.get(shutdownId);
  if (!rec) return false;
  if (rec.state !== 'preparing' && rec.state !== 'awaiting_choice') return false;
  rec.state = 'awaiting_choice';
  return true;
}

/**
 * Mutually exclusive transition: `awaiting_choice -> aborted`.
 * Restores gate to `open` with zero interruptions and caches terminal `aborted`.
 */
export function abortShutdownChoice(
  shutdownId: string,
  processId: string,
): { ok: true; result: ShutdownResponsePayload } | { ok: false; code: 'SHUTDOWN_NOT_FOUND' | 'SHUTDOWN_ALREADY_DRAINING' } {
  const state = gate();
  const rec = state.records.get(shutdownId);
  if (!rec) return { ok: false, code: 'SHUTDOWN_NOT_FOUND' };
  if (rec.state === 'aborted' && rec.terminalResult) {
    return { ok: true, result: rec.terminalResult };
  }
  if (rec.state === 'proceeding' || rec.state === 'completed' || state.state === 'draining') {
    return { ok: false, code: 'SHUTDOWN_ALREADY_DRAINING' };
  }
  const result: ShutdownResponsePayload = {
    shutdownId,
    processId,
    drained: false,
    intentPersisted: false,
    requiresUserChoice: false,
    aborted: true,
    interruptedSessionIds: [],
    results: [],
  };
  rec.state = 'aborted';
  rec.terminalResult = result;
  if (state.activeShutdownId === shutdownId) {
    state.state = 'open';
    state.activeShutdownId = null;
  }
  return { ok: true, result };
}

/**
 * Mutually exclusive transition: `awaiting_choice | preparing -> proceeding`.
 * If `proceed` already won, returns the existing single-flight `drainPromise`.
 * If `abort` already won, rejects with `SHUTDOWN_ABORTED`.
 */
export function tryStartProceedingDrain(
  shutdownId: string,
  startDrain: () => Promise<ShutdownResponsePayload>,
):
  | { ok: true; promise: Promise<ShutdownResponsePayload>; started: boolean }
  | { ok: false; code: 'SHUTDOWN_ABORTED' | 'SHUTDOWN_NOT_FOUND' } {
  const state = gate();
  const rec = state.records.get(shutdownId);
  if (!rec) return { ok: false, code: 'SHUTDOWN_NOT_FOUND' };
  if (rec.state === 'aborted') return { ok: false, code: 'SHUTDOWN_ABORTED' };
  if (rec.state === 'completed' && rec.terminalResult) {
    return { ok: true, promise: Promise.resolve(rec.terminalResult), started: false };
  }
  if (rec.state === 'proceeding' && rec.drainPromise) {
    return { ok: true, promise: rec.drainPromise, started: false };
  }
  rec.state = 'proceeding';
  state.state = 'draining';
  state.activeShutdownId = shutdownId;
  const promise = startDrain().then(
    (result) => {
      rec.state = 'completed';
      rec.terminalResult = result;
      return result;
    },
    (error) => {
      // Keep gate closed (`draining`) once draining began so no new work leaks.
      throw error;
    },
  );
  rec.drainPromise = promise;
  return { ok: true, promise, started: true };
}

export function shutdownInProgressError(): Error & { code: 'SHUTDOWN_IN_PROGRESS' } {
  return Object.assign(new Error('Application shutdown is in progress'), {
    code: 'SHUTDOWN_IN_PROGRESS' as const,
  });
}

/** Test-only reset helper. Never called in production code paths. */
export function resetShutdownGateForTests(): void {
  const state = gate();
  state.state = 'open';
  state.activeShutdownId = null;
  state.records.clear();
}
