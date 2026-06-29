import { isStreamActive } from '@/lib/stream-session-manager';
import { peekMessage, dequeueMessage } from '@/lib/message-queue';
import type { FileAttachment } from '@/types';

type SendMessageFn = (
  content: string,
  files?: FileAttachment[],
  userPromptAppend?: string,
  displayOverride?: string,
  skillName?: string,
) => boolean | Promise<boolean>;

const sendFns = new Map<string, SendMessageFn>();
let initialized = false;

export function registerSendFn(sessionId: string, fn: SendMessageFn): void {
  sendFns.set(sessionId, fn);
}

export function unregisterSendFn(sessionId: string): void {
  sendFns.delete(sessionId);
}

interface StreamSessionEventDetail {
  type: string;
  sessionId: string;
  snapshot: { phase: string };
}

function drainSession(sessionId: string): void {
  const next = peekMessage(sessionId);
  if (!next) return;
  if (isStreamActive(sessionId)) return;

  const fn = sendFns.get(sessionId);
  if (!fn) return;

  const result = fn(
    next.content,
    next.files,
    next.badgeAppend,
    next.blocksJson,
    next.skillName ?? undefined,
  );

  if (result instanceof Promise) {
    result
      .then((started) => { if (started) dequeueMessage(sessionId); })
      .catch((err) => console.error('[queue-drainer] drain failed:', err));
  } else if (result) {
    dequeueMessage(sessionId);
  }
}

export function initQueueDrainer(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.addEventListener('stream-session-event', ((event: Event) => {
    const detail = (event as CustomEvent).detail as StreamSessionEventDetail;
    if (!detail || detail.type !== 'completed') return;

    setTimeout(() => drainSession(detail.sessionId), 0);
  }) as EventListener);
}

export function tryDrainNow(sessionId: string): void {
  drainSession(sessionId);
}
