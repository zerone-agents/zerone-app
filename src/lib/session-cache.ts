import type { Message } from '@/types';

export interface CachedSessionInfo {
  title: string;
  model: string;
  providerId: string;
  workspaceDirectory: string;
  workingDirectory: string;
  permissionProfile: 'default' | 'relaxed' | 'full_access';
  agentId: string;
  extraDirectories: string[];
  isUserBound: boolean;
}

export interface CachedSession {
  messages: Message[];
  hasMore: boolean;
  sessionInfo: CachedSessionInfo;
  cachedAt: number;
}

const MAX_SIZE = 10;
const cache = new Map<string, CachedSession>();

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
  existing.messages = [...existing.messages, ...msgs];
  existing.cachedAt = Date.now();
}

export function invalidateSessionCache(sessionId: string): void {
  cache.delete(sessionId);
}

export function clearAllSessionCache(): void {
  cache.clear();
}
