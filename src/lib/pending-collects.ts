const pendingCollects = new Map<string, Promise<void>>();

export function setPendingCollect(sessionId: string, promise: Promise<void>): void {
  pendingCollects.set(sessionId, promise);
}

export function getPendingCollect(sessionId: string): Promise<void> | undefined {
  return pendingCollects.get(sessionId);
}

/** Snapshot the collectors that were active when shutdown began. */
export function getPendingCollects(sessionIds: readonly string[]): Promise<void>[] {
  return sessionIds.flatMap((sessionId) => {
    const pending = pendingCollects.get(sessionId);
    return pending ? [pending] : [];
  });
}

export function deletePendingCollect(sessionId: string): void {
  pendingCollects.delete(sessionId);
}
