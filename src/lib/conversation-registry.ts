import type { Agent } from '@zerone-agent/agent-sdk';

const globalKey = '__activeSessionRuntimes__' as const;
const interruptedKey = '__interruptedSessions__' as const;
const interruptedTsKey = '__interruptedTimestamps__' as const;

interface ActiveConversation {
  agent: Agent;
  close: () => Promise<void>;
  isStopped?: () => boolean;
  closing?: Promise<void>;
}

function getMap(): Map<string, ActiveConversation> {
  if (!(globalThis as Record<string, unknown>)[globalKey]) {
    (globalThis as Record<string, unknown>)[globalKey] = new Map<string, ActiveConversation>();
  }
  return (globalThis as Record<string, unknown>)[globalKey] as Map<string, ActiveConversation>;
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

export function registerConversation(sessionId: string, conversation: Agent, close = () => conversation.close(), isStopped?: () => boolean): void {
  if (getMap().has(sessionId)) throw new Error('session runtime already registered');
  getMap().set(sessionId, { agent: conversation, close, isStopped });
}

export async function unregisterConversation(sessionId: string): Promise<void> {
  const map = getMap();
  const conversation = map.get(sessionId);
  if (conversation) {
    conversation.closing ??= Promise.resolve().then(conversation.close);
    let closed = false;
    try {
      await conversation.closing;
      closed = true;
    } finally {
      // A failed checkpoint must not pin a dead runtime forever. Unknown or
      // still-running writers remain registered until their owner proves stop.
      if ((closed || conversation.isStopped?.()) && map.get(sessionId) === conversation) {
        map.delete(sessionId);
      }
    }
  }
}

export function getConversation(sessionId: string): Agent | undefined {
  return getMap().get(sessionId)?.agent;
}

export async function closeAllConversations(): Promise<void> {
  const results = await Promise.allSettled([...getMap().keys()].map(unregisterConversation));
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'session settlement failed');
}

export function markSessionInterrupted(sessionId: string, options: { refresh?: boolean } = {}): void {
  const set = getInterruptedSet();
  const timestamps = getInterruptedTimestamps();
  const alreadyMarked = set.has(sessionId);
  set.add(sessionId);
  // Polling/cross-process observation must not slide the 1.5s force-close
  // deadline forward forever. Only the first mark (or an explicit foreground
  // refresh) records the stop time.
  if (!alreadyMarked || options.refresh || !timestamps.has(sessionId)) {
    timestamps.set(sessionId, Date.now());
  }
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
