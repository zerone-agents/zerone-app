import { getDb, getCurrentAccountKey } from '@/lib/db';

export interface OwnerBindingContext {
  sessionId: string;
  generationId: string;
  accountId: string | null;
  workspace: string;
  /** False inside Cron-origin runs so scheduled runs never create recursive Crons. */
  allowCreate: boolean;
}

/** Trusted tenant+account key synced by Electron; null when signed out/unready. */
export function currentOwnerAccountId(): string | null {
  return getCurrentAccountKey();
}

export function effectiveSessionWorkspace(row: {
  sdk_cwd?: string | null;
  working_directory?: string | null;
  workspace_directory?: string | null;
}): string {
  return row.sdk_cwd || row.working_directory || row.workspace_directory || '';
}

export interface OwnerSessionBindingLike {
  owner_session_id?: string | null;
  owner_account_id?: string | null;
  owner_workspace?: string | null;
}

/**
 * Returns a stable machine-readable pause reason, or null when the bound
 * session is safe to run in. Never falls back to a hidden session or default account.
 */
export function computeOwnerPauseReason(binding: OwnerSessionBindingLike): string | null {
  if (!binding.owner_session_id) return null;
  const db = getDb();
  const session = db.prepare(`SELECT status, sdk_cwd, working_directory, workspace_directory
    FROM chat_sessions WHERE id = ?`).get(binding.owner_session_id) as
    | { status?: string | null; sdk_cwd?: string | null; working_directory?: string | null; workspace_directory?: string | null }
    | undefined;
  if (!session) return 'OWNER_SESSION_DELETED: Bound chat session was deleted';
  if (session.status === 'archived' || session.status === 'deleted') {
    return `OWNER_SESSION_${String(session.status).toUpperCase()}: Bound chat session is ${session.status}`;
  }
  const currentAccount = currentOwnerAccountId();
  if (!currentAccount || !binding.owner_account_id) {
    return 'OWNER_ACCOUNT_UNAVAILABLE: Signed-in account is not ready or task account binding is missing';
  }
  if (binding.owner_account_id !== currentAccount) {
    return 'OWNER_ACCOUNT_MISMATCH: Signed-in account changed after task creation';
  }
  const workspace = effectiveSessionWorkspace(session);
  if (binding.owner_workspace && workspace && binding.owner_workspace !== workspace) {
    return 'OWNER_WORKSPACE_MISMATCH: Session workspace changed after task creation';
  }
  return null;
}
