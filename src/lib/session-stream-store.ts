import type { SessionStreamSnapshot } from '@/types';
import type { StreamGenerationInventory, StreamIdentity, StreamSignal, StreamSummarySnapshot } from './live-stream/protocol';
import { emptyStreamSnapshot } from './live-stream/delta-reducer';

export interface SessionStreamSummary {
  sessionId: string;
  phase: SessionStreamSnapshot['phase'];
  active: boolean;
  needsApproval: boolean;
  hasPendingQuestion: boolean;
  completedAt: number | null;
}

export interface SessionStreamLifecycleEvent {
  type: 'permission-request' | 'user-question' | 'completed';
  sessionId: string;
  snapshot: SessionStreamSnapshot;
  signal?: StreamSignal;
}

interface StoredSnapshot {
  sequence: number;
  snapshot: SessionStreamSnapshot;
}

const snapshots = new Map<string, StoredSnapshot>();
let summaries = new Map<string, SessionStreamSummary>();
const summaryListeners = new Set<() => void>();
const lifecycleListeners = new Set<(event: SessionStreamLifecycleEvent) => void>();
const viewListeners = new Map<string, Set<() => void>>();
const liveGenerations = new Map<string, string>();
const liveStarts = new Map<string, number>();
const summarySyncedSessions = new Set<string>();
const reconciledListeners = new Set<(identity: StreamIdentity) => void>();

function emitView(sessionId: string): void { for (const listener of viewListeners.get(sessionId) ?? []) listener(); }
function setSummary(summary: SessionStreamSummary): void {
  if (summariesEqual(summaries.get(summary.sessionId), summary)) return;
  summaries = new Map(summaries).set(summary.sessionId, summary);
  for (const listener of summaryListeners) listener();
}
export function acceptSessionInventory(inventory: StreamGenerationInventory): void {
  const generation = inventory.activeGeneration;
  if (!generation) {
    // Only clear an already-registered generation's active/pending summary.
    // Keep liveGenerations/liveStarts intact so the following stream.reconciled-ack
    // can match and release the old snapshot & subscriptions.
    // Also do not mark a newly started local request (no liveGeneration yet)
    // as completed when an empty rev-0 inventory arrives before POST registers it.
    if (!liveGenerations.has(inventory.sessionId)) return;
    const existing = summaries.get(inventory.sessionId);
    if (existing && (existing.active || existing.needsApproval || existing.hasPendingQuestion)) {
      setSummary({
        sessionId: inventory.sessionId,
        phase: 'completed',
        active: false,
        needsApproval: false,
        hasPendingQuestion: false,
        completedAt: existing.completedAt,
      });
    }
    return;
  }
  const changed = liveGenerations.get(inventory.sessionId) !== generation.generationId;
  liveGenerations.set(inventory.sessionId, generation.generationId);
  liveStarts.set(inventory.sessionId, generation.startedAt);
  if (generation.state === 'interrupted') setSummary({ sessionId: inventory.sessionId, phase: 'error', active: false,
    needsApproval: false, hasPendingQuestion: false, completedAt: generation.interruptedAt ?? null });
  else if (changed && generation.state === 'running') setSummary({ sessionId: inventory.sessionId, phase: 'active', active: true,
    needsApproval: false, hasPendingQuestion: false, completedAt: null });
  // Terminal inventory can precede its signal, including for the same generation.
  // Preserve an exact terminal outcome already supplied by a signal on reconnect.
  else if (generation.state !== 'running' && (changed || summaries.get(inventory.sessionId)?.active)) setSummary({ sessionId: inventory.sessionId, phase: 'completed', active: false,
    needsApproval: false, hasPendingQuestion: false, completedAt: null });
}
export function acceptSessionSummarySnapshot(snapshot: StreamSummarySnapshot): void {
  const existing = summaries.get(snapshot.sessionId);
  const active = snapshot.summary.phase === 'active';
  if (active) summarySyncedSessions.add(snapshot.sessionId);
  else summarySyncedSessions.delete(snapshot.sessionId);
  setSummary({
    sessionId: snapshot.sessionId,
    phase: snapshot.summary.phase,
    active,
    needsApproval: snapshot.summary.pendingPermission,
    hasPendingQuestion: snapshot.summary.pendingQuestions > 0,
    completedAt: active ? null : (existing?.completedAt ?? null),
  });
}
export function acceptSessionSummarySync(snapshots: StreamSummarySnapshot[]): void {
  const present = new Set<string>();
  for (const snapshot of snapshots) {
    present.add(snapshot.sessionId);
    acceptSessionSummarySnapshot(snapshot);
  }
  for (const sessionId of [...summarySyncedSessions]) {
    if (present.has(sessionId)) continue;
    summarySyncedSessions.delete(sessionId);
    if (liveGenerations.has(sessionId)) continue;
    const existing = summaries.get(sessionId);
    if (existing && (existing.active || existing.needsApproval || existing.hasPendingQuestion)) {
      setSummary({
        sessionId,
        phase: 'completed',
        active: false,
        needsApproval: false,
        hasPendingQuestion: false,
        completedAt: existing.completedAt,
      });
    }
  }
}
export function acceptSessionSignal(signal: StreamSignal): void {
  setSummary({ sessionId: signal.sessionId, phase: signal.summary.phase, active: signal.summary.phase === 'active',
    needsApproval: signal.summary.pendingPermission, hasPendingQuestion: signal.summary.pendingQuestions > 0,
    completedAt: signal.action === 'terminal' ? signal.emittedAt : null });
}
export function notifySessionSignal(signal: StreamSignal): void {
  const snapshot = { ...emptyStreamSnapshot(signal.sessionId, signal.emittedAt), phase: signal.summary.phase };
  emitLifecycle({ sessionId: signal.sessionId, signal, snapshot,
    type: signal.kind === 'permission' ? 'permission-request' : signal.kind === 'question' ? 'user-question' : 'completed' });
}
export function getSessionGenerationId(sessionId: string): string | undefined { return liveGenerations.get(sessionId); }
export function isLiveSessionSnapshot(sessionId: string, snapshot: SessionStreamSnapshot): boolean { return liveStarts.get(sessionId) === snapshot.startedAt; }
export function setSessionLiveView(identity: StreamIdentity, sequence: number, snapshot: SessionStreamSnapshot): boolean {
  if (liveGenerations.get(identity.sessionId) !== identity.generationId) return false;
  snapshots.set(identity.sessionId, { sequence, snapshot }); emitView(identity.sessionId); return true;
}
export function subscribeSessionView(sessionId: string, listener: () => void): () => void {
  let listeners = viewListeners.get(sessionId);
  if (!listeners) viewListeners.set(sessionId, listeners = new Set());
  listeners.add(listener);
  return () => { listeners.delete(listener); if (!listeners.size) viewListeners.delete(sessionId); };
}
export function notifySessionReconciled(identity: StreamIdentity): void {
  for (const listener of reconciledListeners) listener(identity);
  if (liveGenerations.get(identity.sessionId) === identity.generationId) {
    if (snapshots.get(identity.sessionId)?.snapshot.startedAt === liveStarts.get(identity.sessionId)) snapshots.delete(identity.sessionId);
    liveGenerations.delete(identity.sessionId); liveStarts.delete(identity.sessionId); emitView(identity.sessionId);
  }
}
export function subscribeSessionReconciled(listener: (identity: StreamIdentity) => void): () => void {
  reconciledListeners.add(listener); return () => reconciledListeners.delete(listener);
}

function makeSummary(snapshot: SessionStreamSnapshot): SessionStreamSummary {
  return {
    sessionId: snapshot.sessionId,
    phase: snapshot.phase,
    active: snapshot.phase === 'active' || snapshot.phase === 'reconnecting',
    needsApproval: !!snapshot.pendingPermission && !snapshot.permissionResolved,
    hasPendingQuestion: snapshot.pendingQuestions.length > 0,
    completedAt: snapshot.completedAt,
  };
}

function summariesEqual(a: SessionStreamSummary | undefined, b: SessionStreamSummary): boolean {
  return !!a
    && a.phase === b.phase
    && a.active === b.active
    && a.needsApproval === b.needsApproval
    && a.hasPendingQuestion === b.hasPendingQuestion
    && a.completedAt === b.completedAt;
}

function emitLifecycle(event: SessionStreamLifecycleEvent): void {
  for (const listener of lifecycleListeners) listener(event);
}

export function setSessionSnapshot(
  sessionId: string,
  sequence: number,
  snapshot: SessionStreamSnapshot,
  deriveLifecycle = true,
): boolean {
  const previous = snapshots.get(sessionId);
  const isNewerGeneration = !!previous
    && snapshot.startedAt > previous.snapshot.startedAt;
  if (previous && !isNewerGeneration && sequence < previous.sequence) {
    console.warn('[stream-trace] store drop stale snapshot', {
      sessionId,
      sequence,
      currentSequence: previous.sequence,
      startedAt: snapshot.startedAt,
      currentStartedAt: previous.snapshot.startedAt,
    });
    return false;
  }

  snapshots.set(sessionId, { sequence, snapshot });
  emitView(sessionId);
  if (!deriveLifecycle) return true;
  const nextSummary = makeSummary(snapshot);
  const previousSummary = summaries.get(sessionId);
  if (!summariesEqual(previousSummary, nextSummary)) {
    summaries = new Map(summaries).set(sessionId, nextSummary);
    for (const listener of summaryListeners) listener();
  }

  const previousSnapshot = previous?.snapshot;
  const previousPermissionId = previousSnapshot?.pendingPermission?.permissionRequestId;
  const permissionId = snapshot.pendingPermission?.permissionRequestId;
  if (permissionId && permissionId !== previousPermissionId && !snapshot.permissionResolved) {
    emitLifecycle({ type: 'permission-request', sessionId, snapshot });
  }

  const previousQuestionId = previousSnapshot?.pendingQuestions.at(-1)?.questionId;
  const questionId = snapshot.pendingQuestions.at(-1)?.questionId;
  if (questionId && questionId !== previousQuestionId) {
    emitLifecycle({ type: 'user-question', sessionId, snapshot });
  }

  const wasTerminal = previousSnapshot
    ? ['completed', 'stopped', 'error'].includes(previousSnapshot.phase)
    : false;
  const isTerminal = ['completed', 'stopped', 'error'].includes(snapshot.phase);
  if (isTerminal && !wasTerminal) {
    emitLifecycle({ type: 'completed', sessionId, snapshot });
  }
  return true;
}

export function getSessionSnapshot(sessionId: string): SessionStreamSnapshot | null {
  return snapshots.get(sessionId)?.snapshot ?? null;
}

export function getSessionSequence(sessionId: string): number {
  return snapshots.get(sessionId)?.sequence ?? 0;
}

export function getSessionStreamSummaries(): ReadonlyMap<string, SessionStreamSummary> {
  return summaries;
}

export function subscribeSessionSummaries(listener: () => void): () => void {
  summaryListeners.add(listener);
  return () => summaryListeners.delete(listener);
}

export function subscribeSessionLifecycle(
  listener: (event: SessionStreamLifecycleEvent) => void,
): () => void {
  lifecycleListeners.add(listener);
  return () => lifecycleListeners.delete(listener);
}

export function removeSessionSnapshot(sessionId: string): void {
  if (snapshots.delete(sessionId)) emitView(sessionId);
  if (summaries.has(sessionId)) {
    summaries = new Map(summaries);
    summaries.delete(sessionId);
    for (const listener of summaryListeners) listener();
  }
}

/** A rolled-back turn has no history to reconcile. Do not notify history listeners. */
export function discardSessionStream(sessionId: string): void {
  liveGenerations.delete(sessionId);
  liveStarts.delete(sessionId);
  summarySyncedSessions.delete(sessionId);
  removeSessionSnapshot(sessionId);
}

export function clearSessionStreamStore(): void {
  snapshots.clear();
  summaries = new Map();
  liveGenerations.clear();
  liveStarts.clear();
  summarySyncedSessions.clear();
}
