import type { Message } from '@/types';
import { getSessionGenerationId, getSessionStreamSummaries } from './session-stream-store';

export interface CachedSessionInfo {
  title: string;
  model: string;
  modelSelectionId?: string;
  modelDisplayName?: string;
  effort?: string;
  providerId: string;
  workspaceDirectory: string;
  workingDirectory: string;
  permissionProfile: 'default' | 'relaxed' | 'full_access';
  agentId: string;
  isUserBound: boolean;
}

export interface CachedSession {
  messages: Message[];
  hasMore: boolean;
  nextCursor?: string;
  sessionInfo: CachedSessionInfo;
  cachedAt: number;
}

const MAX_SIZE = 10;
const GLOBAL_KEY = '__zerone_session_cache__' as const;

const cache: Map<string, CachedSession> =
  ((globalThis as Record<string, unknown>)[GLOBAL_KEY] as Map<string, CachedSession> | undefined) ??
  new Map<string, CachedSession>();
(globalThis as Record<string, unknown>)[GLOBAL_KEY] = cache;

// Pending input belongs to an in-flight send, not to the evictable history page.
const PENDING_KEY = '__zerone_pending_user_messages__' as const;
const pendingMessages: Map<string, Map<string, Message>> =
  ((globalThis as Record<string, unknown>)[PENDING_KEY] as Map<string, Map<string, Message>> | undefined) ?? new Map();
(globalThis as Record<string, unknown>)[PENDING_KEY] = pendingMessages;

export function getPendingUserMessages(sessionId: string): Message[] {
  return [...(pendingMessages.get(sessionId)?.values() ?? [])];
}

export function addPendingUserMessage(message: Message): void {
  let pending = pendingMessages.get(message.session_id);
  if (!pending) pendingMessages.set(message.session_id, pending = new Map());
  pending.set(message.id, message);
  appendCachedMessages(message.session_id, [message]);
}

/** Acknowledge only inputs matched to durable user messages by the history merger. */
export function acknowledgePendingUserMessages(sessionId: string, messageIds: string[]): void {
  const pending = pendingMessages.get(sessionId);
  if (!pending) return;
  for (const id of messageIds) pending.delete(id);
  if (!pending.size) pendingMessages.delete(sessionId);
}

export function clearPendingUserMessages(sessionId: string): void {
  pendingMessages.delete(sessionId);
}

const removalListeners = new Map<string, Set<(messageId: string) => void>>();

export function subscribeCachedMessageRemoval(sessionId: string, listener: (messageId: string) => void): () => void {
  let listeners = removalListeners.get(sessionId);
  if (!listeners) removalListeners.set(sessionId, listeners = new Set());
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) removalListeners.delete(sessionId);
  };
}

export function removeCachedMessage(sessionId: string, messageId: string): void {
  acknowledgePendingUserMessages(sessionId, [messageId]);
  const existing = cache.get(sessionId);
  if (existing) setSessionCache(sessionId, {
    ...existing,
    messages: existing.messages.filter(message => message.id !== messageId),
    cachedAt: Date.now(),
  });
  // The sending hook may have unmounted while POST was pending. Notify the
  // current view by exact local identity, without discarding other messages.
  for (const listener of removalListeners.get(sessionId) ?? []) listener(messageId);
}

export function getSessionCache(sessionId: string): CachedSession | undefined {
  const entry = cache.get(sessionId);
  if (!entry) return undefined;
  cache.delete(sessionId);
  cache.set(sessionId, entry);
  return entry;
}

export function setSessionCache(sessionId: string, data: CachedSession): void {
  if (cache.has(sessionId)) cache.delete(sessionId);
  cache.set(sessionId, data);
  while (cache.size > MAX_SIZE) {
    const oldest = [...cache.keys()].find(id =>
      id !== sessionId && !getSessionStreamSummaries().get(id)?.active && !getSessionGenerationId(id));
    // Keep active inputs until their generation's durable handoff, even when
    // the user visits more than ten conversations while the model is working.
    if (!oldest) break;
    cache.delete(oldest);
  }
}

export function appendCachedMessages(sessionId: string, msgs: Message[]): void {
  const existing = cache.get(sessionId);
  if (!existing) return;
  cache.delete(sessionId);
  cache.set(sessionId, {
    ...existing,
    messages: [...existing.messages, ...msgs],
    cachedAt: Date.now(),
  });
}

export function updateCachedSessionTitle(sessionId: string, title: string): void {
  const existing = cache.get(sessionId);
  if (!existing) return;
  setSessionCache(sessionId, {
    ...existing,
    sessionInfo: {
      ...existing.sessionInfo,
      title,
    },
    cachedAt: Date.now(),
  });
}

export function updateCachedSessionModelDisplayName(sessionId: string, modelDisplayName: string): void {
  const existing = cache.get(sessionId);
  if (!existing) return;
  setSessionCache(sessionId, {
    ...existing,
    sessionInfo: { ...existing.sessionInfo, modelDisplayName },
    cachedAt: Date.now(),
  });
}

export function invalidateSessionCache(sessionId: string): void {
  cache.delete(sessionId);
}

export function clearAllSessionCache(): void {
  cache.clear();
  pendingMessages.clear();
}
