/**
 * Client-side trigger for the /undo slash command.
 * Reuses the existing /api/chat/rollback endpoint.
 */

export async function triggerUndo(
  sessionId: string,
  getLastUserRowid: () => number | null,
  onRollback: (keepUpToRowid: number, promptToRestore?: string | null) => void,
): Promise<void> {
  const rowid = getLastUserRowid();
  if (!rowid) return;

  const res = await fetch('/api/chat/rollback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, rowid }),
  });

  const data = (await res.json()) as {
    success?: boolean;
    promptToRestore?: string | null;
    error?: string;
  };

  if (data.success) {
    onRollback(rowid, data.promptToRestore);
  }
}
