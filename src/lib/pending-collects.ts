// Next.js may bundle the chat, compaction and shutdown routes separately.
// All route bundles in this server process must observe the same pending work.
const DEFAULT_GENERATION_KEY = '__legacy__';

interface PendingCollectsStore {
  bySession: Map<string, Map<string, Set<Promise<void>>>>;
}

const shared = globalThis as typeof globalThis & {
  __zerone_pending_collects_v3__?: PendingCollectsStore;
};

function store(): PendingCollectsStore {
  if (!shared.__zerone_pending_collects_v3__) {
    shared.__zerone_pending_collects_v3__ = { bySession: new Map() };
  }
  return shared.__zerone_pending_collects_v3__;
}

export function setPendingCollect(sessionId: string, promise: Promise<void>, generationId?: string): void {
  const genKey = generationId ?? DEFAULT_GENERATION_KEY;
  const bySession = store().bySession;
  let byGen = bySession.get(sessionId);
  if (!byGen) { byGen = new Map(); bySession.set(sessionId, byGen); }
  let pending = byGen.get(genKey);
  if (!pending) { pending = new Set(); byGen.set(genKey, pending); }
  pending.add(promise);
}

/**
 * Wait on pending collector promise(s).
 * When `generationId` is provided, returns ONLY that generation's pending work
 * so one slow generation never conflates or blocks another in the same session.
 */
export function getPendingCollect(sessionId: string, generationId?: string): Promise<void> | undefined {
  const byGen = store().bySession.get(sessionId);
  if (!byGen) return undefined;
  if (generationId !== undefined) {
    const pending = byGen.get(generationId);
    return pending?.size ? Promise.all([...pending]).then(() => {}) : undefined;
  }
  const all = [...byGen.values()].flatMap(set => [...set]);
  return all.length ? Promise.all(all).then(() => {}) : undefined;
}

/** Snapshot pending persistence, independent of whether its producer is active. */
export function getPendingCollects(sessionIds?: readonly string[]): Promise<void>[] {
  const bySession = store().bySession;
  return (sessionIds ?? [...bySession.keys()]).flatMap((sessionId) => {
    const byGen = bySession.get(sessionId);
    if (!byGen) return [];
    return [...byGen.values()].flatMap(set => [...set]);
  });
}

/** Return exact `(sessionId, generationId)` pairs with unsettled collector promises. */
export function getPendingCollectGenerations(): Array<{ sessionId: string; generationId: string }> {
  const result: Array<{ sessionId: string; generationId: string }> = [];
  for (const [sessionId, byGen] of store().bySession.entries()) {
    for (const [generationId, pending] of byGen.entries()) {
      if (pending.size > 0 && generationId !== DEFAULT_GENERATION_KEY) {
        result.push({ sessionId, generationId });
      }
    }
  }
  return result;
}

export function deletePendingCollect(sessionId: string, promise?: Promise<void>, generationId?: string): void {
  const bySession = store().bySession;
  const byGen = bySession.get(sessionId);
  if (!byGen) return;
  if (!promise) {
    if (generationId !== undefined) {
      byGen.delete(generationId);
      if (byGen.size === 0) bySession.delete(sessionId);
    } else {
      bySession.delete(sessionId);
    }
    return;
  }
  const keys = generationId !== undefined ? [generationId] : [...byGen.keys()];
  for (const key of keys) {
    const pending = byGen.get(key);
    if (!pending) continue;
    pending.delete(promise);
    if (pending.size === 0) byGen.delete(key);
  }
  if (byGen.size === 0) bySession.delete(sessionId);
}
