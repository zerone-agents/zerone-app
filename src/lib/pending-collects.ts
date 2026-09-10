// Next.js may bundle the chat, compaction and shutdown routes separately.
// All route bundles in this server process must observe the same pending work.
const shared = globalThis as typeof globalThis & {
  __zerone_pending_collects_v2__?: Map<string, Set<Promise<void>>>;
};
const pendingCollects = shared.__zerone_pending_collects_v2__ ??= new Map<string, Set<Promise<void>>>();

export function setPendingCollect(sessionId: string, promise: Promise<void>): void {
  let pending = pendingCollects.get(sessionId);
  if (!pending) { pending = new Set(); pendingCollects.set(sessionId, pending); }
  pending.add(promise);
}

export function getPendingCollect(sessionId: string): Promise<void> | undefined {
  const pending = pendingCollects.get(sessionId);
  return pending?.size ? Promise.all([...pending]).then(() => {}) : undefined;
}

/** Snapshot pending persistence, independent of whether its producer is active. */
export function getPendingCollects(sessionIds?: readonly string[]): Promise<void>[] {
  return (sessionIds ?? [...pendingCollects.keys()]).flatMap(sessionId => [...(pendingCollects.get(sessionId) ?? [])]);
}

export function deletePendingCollect(sessionId: string, promise?: Promise<void>): void {
  if (!promise) { pendingCollects.delete(sessionId); return; }
  const pending = pendingCollects.get(sessionId);
  pending?.delete(promise);
  if (pending?.size === 0) pendingCollects.delete(sessionId);
}
