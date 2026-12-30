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
 *   their pre-existing shared visibility semantics for now. Whether these
 *   pre-upgrade unowned tasks should be shared across accounts is still a
 *   product decision pending CEO confirmation; do not auto-bind them.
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

export const CRON_ACCOUNT_KEY_HEADER = 'X-Zerone-Cron-Account-Key';
export const CRON_ACCOUNT_CONTEXT_HEADER = 'X-Zerone-Cron-Account-Context';
export const CRON_ACCOUNT_SYNC_REVISION_HEADER = 'X-Zerone-Cron-Account-Sync-Revision';
export const CRON_TRUSTED_ACCOUNT_CONTEXT = 'trusted';
export const CRON_ACCOUNT_SYNC_PENDING = 'CRON_ACCOUNT_SYNC_PENDING';
export const CRON_ACCOUNT_CONTEXT_MISMATCH = 'CRON_ACCOUNT_CONTEXT_MISMATCH';

/** Safely encode the evaluated account key; `null` is represented explicitly. */
export function encodeCronAccountHeader(accountKey: string | null): string {
  return accountKey === null ? 'null' : encodeURIComponent(accountKey);
}

export function decodeCronAccountHeader(value: string | null): { present: boolean; accountKey: string | null } {
  if (value === null) return { present: false, accountKey: null };
  if (value === 'null') return { present: true, accountKey: null };
  try {
    return { present: true, accountKey: decodeURIComponent(value) };
  } catch {
    return { present: false, accountKey: null };
  }
}

export function responseHasMatchingCronAccount(
  response: Pick<Response, 'headers'>,
  expectedAccountKey: string | null,
): boolean {
  const headerValue = typeof response.headers?.get === 'function'
    ? response.headers.get(CRON_ACCOUNT_KEY_HEADER)
    : null;
  const decoded = decodeCronAccountHeader(headerValue);
  return decoded.present && decoded.accountKey === expectedAccountKey;
}
