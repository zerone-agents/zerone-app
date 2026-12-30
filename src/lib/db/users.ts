import { randomUUID } from 'node:crypto';
import { getDb } from './connection';
import { deleteSetting, getSetting, setSetting } from './settings';
import type { UserInfo, User } from '@/types';

export function upsertUser(userInfo: UserInfo): User {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];

  db.prepare(
    `INSERT INTO users (id, username, email, display_name, tenant_id, org_id, roles_json, permissions_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       username = excluded.username,
       email = excluded.email,
       display_name = excluded.display_name,
       tenant_id = excluded.tenant_id,
       org_id = excluded.org_id,
       roles_json = excluded.roles_json,
       permissions_json = excluded.permissions_json,
       updated_at = excluded.updated_at`
  ).run(
    userInfo.id,
    userInfo.username,
    userInfo.email || null,
    userInfo.display_name || null,
    userInfo.tenant_id || null,
    userInfo.org_id || null,
    JSON.stringify(userInfo.roles || []),
    JSON.stringify(userInfo.permissions || []),
    now,
    now,
  );

  return getUser(userInfo.id)!;
}

export function getUser(id: string): User | undefined {
  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as {
    id: string;
    username: string;
    email: string | null;
    display_name: string | null;
    tenant_id: string | null;
    org_id: string | null;
    roles_json: string;
    permissions_json: string;
    created_at: string;
    updated_at: string;
  } | undefined;

  if (!row) return undefined;

  return {
    id: row.id,
    username: row.username,
    email: row.email,
    display_name: row.display_name,
    tenant_id: row.tenant_id,
    org_id: row.org_id,
    roles: JSON.parse(row.roles_json || '[]'),
    permissions: JSON.parse(row.permissions_json || '[]'),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function getCurrentUser(): User | undefined {
  const userId = getSetting('current_user_id');
  if (!userId) return undefined;
  return getUser(userId);
}

export function setCurrentUserId(userId: string): void {
  setSetting('current_user_id', userId);
}

export function clearCurrentUser(): void {
  const db = getDb();
  db.prepare("DELETE FROM settings WHERE key = 'current_user_id'").run();
}

/**
 * Composite trusted account identity (JSON [tenant_id, user.id]) synced from
 * Electron auth coordinator state. Never falls back to a shared 'default'.
 *
 * The persisted key is also bound to an in-memory launch token for this
 * server process, so a key left in SQLite by a previous Electron/server launch
 * is never treated as current-session authentication before Electron syncs
 * this round's auth state.
 */
export const CURRENT_ACCOUNT_KEY_SETTING = 'current_account_key';
export const CURRENT_ACCOUNT_LAUNCH_SETTING = 'current_account_launch_id';

const launchGlobal = globalThis as typeof globalThis & {
  __zerone_cron_account_launch_token_v1__?: string;
};

function currentProcessAccountLaunchToken(): string {
  if (!launchGlobal.__zerone_cron_account_launch_token_v1__) {
    launchGlobal.__zerone_cron_account_launch_token_v1__ = randomUUID();
  }
  return launchGlobal.__zerone_cron_account_launch_token_v1__;
}

export function getCurrentAccountKey(): string | null {
  try {
    const value = getSetting(CURRENT_ACCOUNT_KEY_SETTING);
    const launchId = getSetting(CURRENT_ACCOUNT_LAUNCH_SETTING);
    if (!value || !value.trim()) return null;
    if (!launchId || launchId !== currentProcessAccountLaunchToken()) return null;
    return value;
  } catch {
    return null;
  }
}

export function setCurrentAccountKey(accountKey: string | null): void {
  if (accountKey === null) {
    deleteSetting(CURRENT_ACCOUNT_KEY_SETTING);
    deleteSetting(CURRENT_ACCOUNT_LAUNCH_SETTING);
    clearCurrentUser();
    return;
  }
  setSetting(CURRENT_ACCOUNT_KEY_SETTING, accountKey);
  setSetting(CURRENT_ACCOUNT_LAUNCH_SETTING, currentProcessAccountLaunchToken());
  try {
    const parsed: unknown = JSON.parse(accountKey);
    if (Array.isArray(parsed) && typeof parsed[1] === 'string' && parsed[1].length > 0) {
      setCurrentUserId(parsed[1]);
    }
  } catch {
    // Non-JSON opaque keys still work as a composite account identity.
  }
}

export function deleteUser(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return result.changes > 0;
}
