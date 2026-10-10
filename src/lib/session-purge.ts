import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { purgeSDKScope } from '@/lib/session-store/purge';

import type { ChatSession } from '@/types';
import { purgeSessionDatabase,getDb } from '@/lib/db';
import { unregisterConversation, clearSessionInterrupted } from '@/lib/conversation-registry';
import { deletePendingCollect,getPendingCollect } from '@/lib/pending-collects';
import { SessionApprovedRegistry } from '@/lib/permission-policy';
import { rejectPendingPermissionsForSession } from '@/lib/permission-registry';
import { rejectPendingQuestionsForSession } from '@/lib/question-registry';
import { clearQueue } from '@/lib/message-queue';
import { getStreamRegistry } from '@/lib/stream-registry';

function getWorkspaceRoot(): string {
  return path.join(os.homedir(), '.zerone', 'workspace');
}

export function getExpectedWorkspacePath(sessionId: string): string {
  return path.join(getWorkspaceRoot(), sessionId);
}

function getOwnedWorkspacePath(session: ChatSession): string | undefined {
  // A user-bound session owns its cwd, not the temporary Zerone workspace.
  // Skip workspace cleanup while allowing the session itself to be purged.
  if (session.is_user_bound) return undefined;

  const expected = path.resolve(getExpectedWorkspacePath(session.id));
  const configured = session.workspace_directory
    ? path.resolve(session.workspace_directory)
    : expected;

  if (configured !== expected) {
    throw new Error('Session workspace is not a removable temporary workspace');
  }

  return expected;
}

async function removeWorkspace(workspacePath: string): Promise<void> {
  try {
    await fs.lstat(workspacePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  await fs.rm(workspacePath, { recursive: true, force: true });
}

async function clearSessionRuntime(sessionId: string): Promise<void> {
  getStreamRegistry().remove(sessionId);
  await unregisterConversation(sessionId);
  clearSessionInterrupted(sessionId);
  rejectPendingPermissionsForSession(sessionId);
  rejectPendingQuestionsForSession(sessionId);
  clearQueue(sessionId);
  deletePendingCollect(sessionId);
  SessionApprovedRegistry.clear(sessionId);
}

/**
 * Remove every local resource owned by an archived session.
 *
 * Freeze/tombstone SDK roots before filesystem cleanup, then remove the App row.
 * A failure leaves the archived row and deletion intent intact for a safe retry.
 * Legacy JSON is retained; the import tombstone prevents resurrection.
 */
export async function purgeArchivedSession(session: ChatSession): Promise<void> {
  if (session.status !== 'archived') {
    throw new Error('Only archived sessions can be permanently deleted');
  }

  const workspacePath = getOwnedWorkspacePath(session);
  getStreamRegistry().interrupt(session.id);
  rejectPendingPermissionsForSession(session.id);
  rejectPendingQuestionsForSession(session.id);
  await unregisterConversation(session.id);
  await getPendingCollect(session.id);
  await purgeSDKScope(getDb(),session.id);
  if (workspacePath) await removeWorkspace(workspacePath);

  await clearSessionRuntime(session.id);
  if (!purgeSessionDatabase(session.id)) {
    throw new Error('Failed to delete session database records');
  }
}
