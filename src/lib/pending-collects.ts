const pendingCollects = new Map<string, Promise<void>>();

export function setPendingCollect(sessionId: string, promise: Promise<void>): void {
  pendingCollects.set(sessionId, promise);
}

export function getPendingCollect(sessionId: string): Promise<void> | undefined {
  return pendingCollects.get(sessionId);
}

export function deletePendingCollect(sessionId: string): void {
  pendingCollects.delete(sessionId);
}
