import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { deleteSession as deleteSdkSession } from '@zerone-agent/open-agent-sdk';

import type { ChatSession } from '@/types';
import { purgeSessionDatabase } from '@/lib/db';
import { unregisterConversation, clearSessionInterrupted } from '@/lib/conversation-registry';
import { deletePendingCollect } from '@/lib/pending-collects';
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

function clearSessionRuntime(sessionId: string): void {
  getStreamRegistry().remove(sessionId);
  unregisterConversation(sessionId);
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
 * Filesystem cleanup intentionally happens before the database mutation. A
 * failure leaves the archived row intact so the user can retry the operation.
 */
export async function purgeArchivedSession(session: ChatSession): Promise<void> {
  if (session.status !== 'archived') {
    throw new Error('Only archived sessions can be permanently deleted');
  }

  const workspacePath = getOwnedWorkspacePath(session);
  if (session.sdk_session_id) {
    const deleted = await deleteSdkSession(session.sdk_session_id);
    if (!deleted) throw new Error('Failed to delete SDK session transcript');
  }
  if (workspacePath) await removeWorkspace(workspacePath);

  clearSessionRuntime(session.id);
  if (!purgeSessionDatabase(session.id)) {
    throw new Error('Failed to delete session database records');
  }
}
