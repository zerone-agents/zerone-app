import type { Agent } from '@zerone-agent/open-agent-sdk';

const globalKey = '__activeConversations__' as const;
const interruptedKey = '__interruptedSessions__' as const;
const interruptedTsKey = '__interruptedTimestamps__' as const;

function getMap(): Map<string, Agent> {
  if (!(globalThis as Record<string, unknown>)[globalKey]) {
    (globalThis as Record<string, unknown>)[globalKey] = new Map<string, Agent>();
  }
  return (globalThis as Record<string, unknown>)[globalKey] as Map<string, Agent>;
}

function getInterruptedSet(): Set<string> {
  if (!(globalThis as Record<string, unknown>)[interruptedKey]) {
    (globalThis as Record<string, unknown>)[interruptedKey] = new Set<string>();
  }
  return (globalThis as Record<string, unknown>)[interruptedKey] as Set<string>;
}

function getInterruptedTimestamps(): Map<string, number> {
  if (!(globalThis as Record<string, unknown>)[interruptedTsKey]) {
    (globalThis as Record<string, unknown>)[interruptedTsKey] = new Map<string, number>();
  }
  return (globalThis as Record<string, unknown>)[interruptedTsKey] as Map<string, number>;
}

export function registerConversation(sessionId: string, conversation: Agent): void {
  getMap().set(sessionId, conversation);
}

export function unregisterConversation(sessionId: string): void {
  const map = getMap();
  const conversation = map.get(sessionId);
  if (conversation) {
    try {
      conversation.close();
    } catch {
      // best effort
    }
    map.delete(sessionId);
  }
}

export function getConversation(sessionId: string): Agent | undefined {
  return getMap().get(sessionId);
}

export function closeAllConversations(): void {
  const map = getMap();
  for (const [, conversation] of map) {
    try {
      conversation.close();
    } catch {
      // best effort
    }
  }
  map.clear();
}

export function markSessionInterrupted(sessionId: string): void {
  getInterruptedSet().add(sessionId);
  getInterruptedTimestamps().set(sessionId, Date.now());
}

export function wasSessionInterrupted(sessionId: string): boolean {
  return getInterruptedSet().has(sessionId);
}

export function getInterruptedTimestamp(sessionId: string): number | undefined {
  return getInterruptedTimestamps().get(sessionId);
}

export function clearSessionInterrupted(sessionId: string): void {
  getInterruptedSet().delete(sessionId);
  getInterruptedTimestamps().delete(sessionId);
}
