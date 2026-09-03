import type { Message } from '@/types';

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
  sessionInfo: CachedSessionInfo;
  cachedAt: number;
}

const MAX_SIZE = 10;
const GLOBAL_KEY = '__zerone_session_cache__' as const;

const cache: Map<string, CachedSession> =
  ((globalThis as Record<string, unknown>)[GLOBAL_KEY] as Map<string, CachedSession> | undefined) ??
  new Map<string, CachedSession>();
(globalThis as Record<string, unknown>)[GLOBAL_KEY] = cache;

export function resolveSessionDirectory(workingDirectory: string, workspaceDirectory: string): string {
  return workingDirectory || workspaceDirectory || '';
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
  if (cache.size > MAX_SIZE) {
    const oldest = cache.keys().next().value as string | undefined;
    if (oldest) cache.delete(oldest);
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
}
