import { isStreamActive, recoverStaleStream } from '@/lib/stream-session-manager';
import { getQueueWithdrawalIntent, peekMessage, removeMessage, setQueueSending } from '@/lib/message-queue';
import { subscribeSessionLifecycle } from '@/lib/session-stream-store';
import type { SendMessageFn as Send } from '@/types';

type SendMessageFn = Send<boolean | Promise<boolean>>;

const sendFns = new Map<string, SendMessageFn>();
const drainingSessions = new Set<string>();
const runtimeWakeups = new Map<string, Set<() => void>>();
const runtimeWakeSignals = new Set<string>();
let initialized = false;
export const RUNTIME_POLL_INTERVAL_MS = 1_000;

export const STEER_MESSAGE_PROMPT = [
  'The following message is supplemental information from the user.',
  'Unless it explicitly instructs otherwise, continue the task currently in progress',
  'and incorporate this information; do not abandon the task solely because of this message.',
].join(' ');

export function registerSendFn(sessionId: string, fn: SendMessageFn): void {
  sendFns.set(sessionId, fn);
}

export function unregisterSendFn(sessionId: string): void {
  sendFns.delete(sessionId);
}

function waitForRuntimeWakeup(sessionId: string): Promise<void> {
  // Completion can arrive between the status response and registration of the
  // waiter below. Consume that signal instead of missing a full fallback tick.
  if (runtimeWakeSignals.delete(sessionId)) return Promise.resolve();
  return new Promise((resolve) => {
    const wakeups = runtimeWakeups.get(sessionId) ?? new Set<() => void>();
    runtimeWakeups.set(sessionId, wakeups);
    const finish = () => {
      clearTimeout(timer);
      wakeups.delete(finish);
      if (wakeups.size === 0) runtimeWakeups.delete(sessionId);
      resolve();
    };
    const timer = setTimeout(finish, RUNTIME_POLL_INTERVAL_MS);
    wakeups.add(finish);
  });
}

function wakeRuntimeWaiters(sessionId: string): void {
  runtimeWakeSignals.add(sessionId);
  for (const wake of runtimeWakeups.get(sessionId) ?? []) wake();
}

async function waitForBackendIdle(sessionId: string): Promise<boolean> {
  while (peekMessage(sessionId) && sendFns.has(sessionId)) {
    const queuedHead = peekMessage(sessionId);
    if (queuedHead && getQueueWithdrawalIntent(sessionId, queuedHead.id)) return false;
    try {
      const response = await fetch(
        `/api/chat/sessions/${encodeURIComponent(sessionId)}/stream-status`,
      );
      if (response.ok) {
        const status = await response.json() as { active?: boolean; dbActive?: boolean };
        if (!status.active) return true;
        // A Steer boundary abort releases the DB runtime lock synchronously,
        // while the in-memory registry may still be winding down the old
        // reader. The released lock is the authoritative hand-off signal for
        // the promoted message; otherwise this queue can wait forever on the
        // old registry state.
        if (peekMessage(sessionId)?.steerOrder !== undefined && status.dbActive === false) {
          return true;
        }
      }
    } catch {
      // Retry while this session still has a mounted sender and queued work.
    }
    // A stream lifecycle completion wakes this immediately. The timer is only
    // a cross-process fallback when that client-side signal is missed.
    await waitForRuntimeWakeup(sessionId);
  }
  return false;
}

async function drainSession(sessionId: string): Promise<void> {
  if (drainingSessions.has(sessionId)) return;
  const next = peekMessage(sessionId);
  if (!next || !sendFns.has(sessionId) || getQueueWithdrawalIntent(sessionId, next.id)) return;

  drainingSessions.add(sessionId);
  let sendingId: string | undefined;
  try {
    if (!await waitForBackendIdle(sessionId)) return;
    if (isStreamActive(sessionId)) recoverStaleStream(sessionId);
    const current = peekMessage(sessionId);
    const fn = sendFns.get(sessionId);
    // The queue may have been reordered while this drain was waiting for the
    // old stream. Always send the current head: rejecting it here loses the
    // queue notification because this session is already marked as draining.
    if (!current || !fn || getQueueWithdrawalIntent(sessionId, current.id)
      || (current.skillName && !current.skillSourceId)) return;

    sendingId = current.id;
    setQueueSending(sendingId, true);
    const started = await fn(
      current.content,
      current.files,
      current.steerOrder !== undefined
        ? [current.badgeAppend, STEER_MESSAGE_PROMPT].filter(Boolean).join('\n\n')
        : current.badgeAppend,
      current.blocksJson,
      current.skillName && current.skillSourceId
        ? { skillName: current.skillName, skillSourceId: current.skillSourceId }
        : undefined,
      current.id,
    );
    if (started && !getQueueWithdrawalIntent(sessionId, current.id)) removeMessage(sessionId, current.id);
  } catch (error) {
    console.error('[queue-drainer] drain failed:', error);
  } finally {
    if (sendingId) setQueueSending(sendingId, false);
    drainingSessions.delete(sessionId);
  }
}

export function initQueueDrainer(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  subscribeSessionLifecycle((event) => {
    if (event.type !== 'completed') return;

    wakeRuntimeWaiters(event.sessionId);
    void drainSession(event.sessionId);
  });
}

export function notifyQueueItemWithdrawal(sessionId: string): void {
  wakeRuntimeWaiters(sessionId);
  void drainSession(sessionId);
}

export function tryDrainNow(sessionId: string): void {
  void drainSession(sessionId);
}
