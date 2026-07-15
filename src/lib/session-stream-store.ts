import type { SessionStreamSnapshot } from '@/types';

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
}

interface StoredSnapshot {
  sequence: number;
  snapshot: SessionStreamSnapshot;
}

const snapshots = new Map<string, StoredSnapshot>();
let summaries = new Map<string, SessionStreamSummary>();
const summaryListeners = new Set<() => void>();
const lifecycleListeners = new Set<(event: SessionStreamLifecycleEvent) => void>();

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
  if (!snapshots.delete(sessionId)) return;
  if (summaries.has(sessionId)) {
    summaries = new Map(summaries);
    summaries.delete(sessionId);
    for (const listener of summaryListeners) listener();
  }
}

export function clearSessionStreamStore(): void {
  snapshots.clear();
  summaries = new Map();
}
