import type { Query } from '@anthropic-ai/claude-agent-sdk';

const globalKey = '__activeConversations__' as const;
const interruptedKey = '__interruptedSessions__' as const;

function getMap(): Map<string, Query> {
  if (!(globalThis as Record<string, unknown>)[globalKey]) {
    (globalThis as Record<string, unknown>)[globalKey] = new Map<string, Query>();
  }
  return (globalThis as Record<string, unknown>)[globalKey] as Map<string, Query>;
}

function getInterruptedSet(): Set<string> {
  if (!(globalThis as Record<string, unknown>)[interruptedKey]) {
    (globalThis as Record<string, unknown>)[interruptedKey] = new Set<string>();
  }
  return (globalThis as Record<string, unknown>)[interruptedKey] as Set<string>;
}

export function registerConversation(sessionId: string, conversation: Query): void {
  getMap().set(sessionId, conversation);
}

export function unregisterConversation(sessionId: string): void {
  getMap().delete(sessionId);
}

export function getConversation(sessionId: string): Query | undefined {
  return getMap().get(sessionId);
}

export function markSessionInterrupted(sessionId: string): void {
  getInterruptedSet().add(sessionId);
}

export function wasSessionInterrupted(sessionId: string): boolean {
  return getInterruptedSet().has(sessionId);
}

export function clearSessionInterrupted(sessionId: string): void {
  getInterruptedSet().delete(sessionId);
}
