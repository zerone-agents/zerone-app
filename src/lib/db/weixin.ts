import { getDb } from './connection';

export interface WeixinAccountRow {
  account_id: string;
  user_id: string;
  base_url: string;
  cdn_base_url: string;
  token: string;
  name: string;
  enabled: number;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export function listWeixinAccounts(): WeixinAccountRow[] {
  const db = getDb();
  return db.prepare('SELECT * FROM weixin_accounts ORDER BY created_at DESC').all() as WeixinAccountRow[];
}

export function getWeixinAccount(accountId: string): WeixinAccountRow | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM weixin_accounts WHERE account_id = ?').get(accountId) as WeixinAccountRow | undefined;
}

export function upsertWeixinAccount(params: {
  accountId: string;
  userId?: string;
  baseUrl?: string;
  cdnBaseUrl?: string;
  token?: string;
  name?: string;
  enabled?: boolean;
}): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(`
    INSERT INTO weixin_accounts (account_id, user_id, base_url, cdn_base_url, token, name, enabled, last_login_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET
      user_id = COALESCE(excluded.user_id, weixin_accounts.user_id),
      base_url = COALESCE(excluded.base_url, weixin_accounts.base_url),
      cdn_base_url = COALESCE(excluded.cdn_base_url, weixin_accounts.cdn_base_url),
      token = COALESCE(excluded.token, weixin_accounts.token),
      name = COALESCE(excluded.name, weixin_accounts.name),
      enabled = excluded.enabled,
      last_login_at = excluded.last_login_at,
      updated_at = excluded.updated_at
  `).run(
    params.accountId,
    params.userId || '',
    params.baseUrl || '',
    params.cdnBaseUrl || '',
    params.token || '',
    params.name || '',
    params.enabled !== false ? 1 : 0,
    now,
    now,
    now,
  );
}

export function deleteWeixinAccount(accountId: string): boolean {
  const db = getDb();
  db.prepare('DELETE FROM weixin_context_tokens WHERE account_id = ?').run(accountId);
  db.prepare('DELETE FROM channel_offsets WHERE channel_type = ?').run(`weixin:${accountId}`);
  const result = db.prepare('DELETE FROM weixin_accounts WHERE account_id = ?').run(accountId);
  return result.changes > 0;
}

export function setWeixinAccountEnabled(accountId: string, enabled: boolean): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    'UPDATE weixin_accounts SET enabled = ?, updated_at = ? WHERE account_id = ?'
  ).run(enabled ? 1 : 0, now, accountId);
}

export function getWeixinContextToken(accountId: string, peerUserId: string): string | undefined {
  const db = getDb();
  const row = db.prepare(
    'SELECT context_token FROM weixin_context_tokens WHERE account_id = ? AND peer_user_id = ?'
  ).get(accountId, peerUserId) as { context_token: string } | undefined;
  return row?.context_token;
}

export function upsertWeixinContextToken(accountId: string, peerUserId: string, contextToken: string): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(`
    INSERT INTO weixin_context_tokens (account_id, peer_user_id, context_token, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(account_id, peer_user_id) DO UPDATE SET
      context_token = excluded.context_token,
      updated_at = excluded.updated_at
  `).run(accountId, peerUserId, contextToken, now);
}

export function deleteWeixinContextTokensByAccount(accountId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM weixin_context_tokens WHERE account_id = ?').run(accountId);
}
