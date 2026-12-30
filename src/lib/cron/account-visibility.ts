import type { AuthState } from '@/types';

type CronTaskAccountBinding = {
  ownerSessionId?: string | null;
  ownerAccountId?: string | null;
};

/**
 * Same composite key format Electron syncs to the server:
 * JSON [tenant_id, user.id]. Returns null when auth is not ready or signed out.
 */
export function getCronAccountKeyFromAuthState(state: AuthState | null | undefined): string | null {
  if (!state || state.status !== 'authenticated') return null;
  return JSON.stringify([state.user.tenant_id, state.user.id]);
}

/**
 * Account visibility for the Cron task center.
 *
 * - Account-bound tasks are visible only to the exact trusted account key.
 * - A task with an owner session but no account binding is incomplete and
 *   fails closed (never treated as a shared legacy task).
 * - Legacy independent tasks (no owner session and no owner account) keep
 *   their pre-existing shared visibility semantics.
 */
export function isCronTaskVisibleToAccount(task: unknown, accountKey: string | null): boolean {
  const binding = task as CronTaskAccountBinding | null | undefined;
  const ownerAccountId = typeof binding?.ownerAccountId === 'string' && binding.ownerAccountId.length > 0
    ? binding.ownerAccountId
    : null;
  if (ownerAccountId) {
    return Boolean(accountKey) && ownerAccountId === accountKey;
  }
  if (binding?.ownerSessionId) return false;
  return true;
}

export function filterVisibleCronTasks<T>(tasks: T[], accountKey: string | null): T[] {
  return tasks.filter((task) => isCronTaskVisibleToAccount(task, accountKey));
}
