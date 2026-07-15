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
let initialized = false;

export function registerSendFn(sessionId: string, fn: SendMessageFn): void {
  sendFns.set(sessionId, fn);
}

export function unregisterSendFn(sessionId: string): void {
  sendFns.delete(sessionId);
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

  subscribeSessionLifecycle((event) => {
    if (event.type !== 'completed') return;

    setTimeout(() => drainSession(event.sessionId), 0);
  });
}

export function tryDrainNow(sessionId: string): void {
  drainSession(sessionId);
}
