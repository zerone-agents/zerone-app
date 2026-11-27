/**
 * Client-side trigger for the /undo slash command.
 * Reuses the existing /api/chat/rollback endpoint.
 */

import type { MessageIdentity } from './session-store/types';

export async function triggerUndo(
  sessionId: string,
  getLastUserSource: () => MessageIdentity | null,
  onRollback: (promptToRestore?: string | null) => void,
): Promise<void> {
  const source = getLastUserSource();
  if (!source) return;

  const res = await fetch('/api/chat/rollback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, source }),
  });

  const data = (await res.json()) as {
    success?: boolean;
    promptToRestore?: string | null;
    error?: string;
  };

  if (data.success) {
    onRollback(data.promptToRestore);
  }
}
