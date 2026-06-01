import { getDb } from './connection';
import { getSetting, setSetting, deleteSetting } from './settings';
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

export function deleteUser(id: string): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM users WHERE id = ?').run(id);
  return result.changes > 0;
}
