import { isStreamActive } from '@/lib/stream-session-manager';
import { peekMessage, dequeueMessage } from '@/lib/message-queue';
import { subscribeSessionLifecycle } from '@/lib/session-stream-store';
import type { FileAttachment } from '@/types';

type SendMessageFn = (
  content: string,
  files?: FileAttachment[],
  userPromptAppend?: string,
  displayOverride?: string,
  skillName?: string,
) => boolean | Promise<boolean>;

const sendFns = new Map<string, SendMessageFn>();
const drainingSessions = new Set<string>();
let initialized = false;
const RUNTIME_POLL_INTERVAL_MS = 100;

export function registerSendFn(sessionId: string, fn: SendMessageFn): void {
  sendFns.set(sessionId, fn);
}

export function unregisterSendFn(sessionId: string): void {
  sendFns.delete(sessionId);
}

async function waitForBackendIdle(sessionId: string): Promise<boolean> {
  let lastActive: boolean | undefined;
  while (peekMessage(sessionId) && sendFns.has(sessionId)) {
    try {
      const response = await fetch(
        `/api/chat/sessions/${encodeURIComponent(sessionId)}/stream-status`,
      );
      if (response.ok) {
        const status = await response.json() as { active?: boolean };
        if (status.active !== lastActive) {
          console.log('[stream-trace] queue runtime status', {
            sessionId,
            active: !!status.active,
          });
          lastActive = status.active;
        }
        if (!status.active) return true;
      }
    } catch {
      // Retry while this session still has a mounted sender and queued work.
    }
    await new Promise((resolve) => setTimeout(resolve, RUNTIME_POLL_INTERVAL_MS));
  }
  return false;
}

async function drainSession(sessionId: string): Promise<void> {
  if (drainingSessions.has(sessionId)) return;
  const next = peekMessage(sessionId);
  if (!next || isStreamActive(sessionId) || !sendFns.has(sessionId)) return;

  drainingSessions.add(sessionId);
  try {
    if (!await waitForBackendIdle(sessionId)) return;
    const current = peekMessage(sessionId);
    const fn = sendFns.get(sessionId);
    if (!current || current.id !== next.id || !fn) return;

    console.log('[stream-trace] queue send start', {
      sessionId,
      messageId: current.id,
    });
    const started = await fn(
      current.content,
      current.files,
      current.badgeAppend,
      current.blocksJson,
      current.skillName ?? undefined,
    );
    console.log('[stream-trace] queue send result', {
      sessionId,
      messageId: current.id,
      started,
    });
    if (started && peekMessage(sessionId)?.id === current.id) {
      dequeueMessage(sessionId);
    }
  } catch (error) {
    console.error('[queue-drainer] drain failed:', error);
  } finally {
    drainingSessions.delete(sessionId);
  }
}

export function initQueueDrainer(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  subscribeSessionLifecycle((event) => {
    if (event.type !== 'completed') return;

    void drainSession(event.sessionId);
  });
}

export function tryDrainNow(sessionId: string): void {
  void drainSession(sessionId);
}
