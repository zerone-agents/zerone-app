/**
 * Shared commit for the rollback button and the /undo slash command.
 * Reuses the existing /api/chat/rollback endpoint.
 */

import type { MessageIdentity } from './session-store/types';

export type RollbackHandler = (source: MessageIdentity) => Promise<boolean> | void;

// Navigation can remount the same session before the commit response arrives.
// A remounted page must not read the old branch or enable a second sender.
const pending = new Map<string, Promise<boolean>>();
export function pendingRollback(sessionId: string) {
  return pending.get(sessionId);
}

export async function triggerUndo(
  sessionId: string,
  getLastUserSource: () => MessageIdentity | null,
  onRollback: (promptToRestore?: string | null) => void | Promise<void>,
): Promise<boolean> {
  const source = getLastUserSource();
  if (!source || pending.has(sessionId)) return false;
  const operation = commitRollback(sessionId, source, onRollback).catch(() => false);
  pending.set(sessionId, operation);
  try { return await operation; }
  finally { pending.delete(sessionId); }
}

async function commitRollback(
  sessionId: string,
  source: MessageIdentity,
  onRollback: (promptToRestore?: string | null) => void | Promise<void>,
) {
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

  if (!res.ok || !data.success) return false;
  await onRollback(data.promptToRestore);
  return true;
}
