import crypto from 'crypto';
import { getDb } from './connection';
import type { ChannelType, ChannelBinding } from '../bridge/types';

export function getChannelBinding(channelType: ChannelType, chatId: string): ChannelBinding | undefined {
  const db = getDb();
  const row = db.prepare(
    'SELECT * FROM channel_bindings WHERE channel_type = ? AND chat_id = ?'
  ).get(channelType, chatId) as {
    id: string; channel_type: string; chat_id: string; zerone_session_id: string;
    sdk_session_id: string; working_directory: string; model: string; mode: string;
    active: number; created_at: string; updated_at: string;
  } | undefined;
  if (!row) return undefined;
  return {
    id: row.id,
    channelType: row.channel_type as ChannelType,
    chatId: row.chat_id,
    zeroneSessionId: row.zerone_session_id,
    sdkSessionId: row.sdk_session_id,
    workingDirectory: row.working_directory,
    model: row.model,
    mode: row.mode as 'code' | 'plan' | 'ask',
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function upsertChannelBinding(params: {
  channelType: ChannelType;
  chatId: string;
  zeroneSessionId: string;
  sdkSessionId?: string;
  workingDirectory?: string;
  model?: string;
  mode?: 'code' | 'plan' | 'ask';
}): ChannelBinding {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const existing = getChannelBinding(params.channelType, params.chatId);

  if (existing) {
    db.prepare(
      `UPDATE channel_bindings SET zerone_session_id = ?, sdk_session_id = ?, working_directory = ?, model = ?, mode = ?, updated_at = ?
       WHERE channel_type = ? AND chat_id = ?`
    ).run(
      params.zeroneSessionId,
      params.sdkSessionId ?? existing.sdkSessionId,
      params.workingDirectory ?? existing.workingDirectory,
      params.model ?? existing.model,
      params.mode ?? existing.mode,
      now,
      params.channelType,
      params.chatId,
    );
  } else {
    const id = crypto.randomBytes(16).toString('hex');
    db.prepare(
      `INSERT INTO channel_bindings (id, channel_type, chat_id, zerone_session_id, sdk_session_id, working_directory, model, mode, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(
      id,
      params.channelType,
      params.chatId,
      params.zeroneSessionId,
      params.sdkSessionId || '',
      params.workingDirectory || '',
      params.model || '',
      params.mode || 'code',
      now,
      now,
    );
  }

  return getChannelBinding(params.channelType, params.chatId)!;
}

export function listChannelBindings(channelType?: ChannelType): ChannelBinding[] {
  const db = getDb();
  let rows: Array<{
    id: string; channel_type: string; chat_id: string; zerone_session_id: string;
    sdk_session_id: string; working_directory: string; model: string; mode: string;
    active: number; created_at: string; updated_at: string;
  }>;

  if (channelType) {
    rows = db.prepare('SELECT * FROM channel_bindings WHERE channel_type = ? ORDER BY updated_at DESC').all(channelType) as typeof rows;
  } else {
    rows = db.prepare('SELECT * FROM channel_bindings ORDER BY updated_at DESC').all() as typeof rows;
  }

  return rows.map(row => ({
    id: row.id,
    channelType: row.channel_type as ChannelType,
    chatId: row.chat_id,
    zeroneSessionId: row.zerone_session_id,
    sdkSessionId: row.sdk_session_id,
    workingDirectory: row.working_directory,
    model: row.model,
    mode: row.mode as 'code' | 'plan' | 'ask',
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export function updateChannelBinding(
  id: string,
  updates: Partial<Pick<ChannelBinding, 'sdkSessionId' | 'workingDirectory' | 'model' | 'mode' | 'active'>>,
): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const sets: string[] = ['updated_at = ?'];
  const values: unknown[] = [now];

  if (updates.sdkSessionId !== undefined) { sets.push('sdk_session_id = ?'); values.push(updates.sdkSessionId); }
  if (updates.workingDirectory !== undefined) { sets.push('working_directory = ?'); values.push(updates.workingDirectory); }
  if (updates.model !== undefined) { sets.push('model = ?'); values.push(updates.model); }
  if (updates.mode !== undefined) { sets.push('mode = ?'); values.push(updates.mode); }
  if (updates.active !== undefined) { sets.push('active = ?'); values.push(updates.active ? 1 : 0); }

  values.push(id);
  db.prepare(`UPDATE channel_bindings SET ${sets.join(', ')} WHERE id = ?`).run(...values);
}

export function getChannelOffset(channelType: ChannelType | string): string {
  const db = getDb();
  const row = db.prepare('SELECT offset_value FROM channel_offsets WHERE channel_type = ?').get(channelType) as { offset_value: string } | undefined;
  return row?.offset_value || '0';
}

export function setChannelOffset(channelType: ChannelType | string, offsetValue: string): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT INTO channel_offsets (channel_type, offset_value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(channel_type) DO UPDATE SET offset_value = excluded.offset_value, updated_at = excluded.updated_at`
  ).run(channelType, offsetValue, now);
}

export function checkDedup(dedupKey: string): boolean {
  const db = getDb();
  const row = db.prepare('SELECT 1 FROM channel_dedupe WHERE dedup_key = ?').get(dedupKey);
  return !!row;
}

export function insertDedup(dedupKey: string, ttlMs: number = 24 * 60 * 60 * 1000): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const expiresAt = new Date(Date.now() + ttlMs).toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT OR IGNORE INTO channel_dedupe (dedup_key, created_at, expires_at) VALUES (?, ?, ?)`
  ).run(dedupKey, now, expiresAt);
}

export function cleanupExpiredDedup(): number {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const result = db.prepare('DELETE FROM channel_dedupe WHERE expires_at < ?').run(now);
  return result.changes;
}

export function insertOutboundRef(params: {
  channelType: ChannelType;
  chatId: string;
  zeroneSessionId: string;
  platformMessageId: string;
  purpose?: string;
}): void {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT INTO channel_outbound_refs (id, channel_type, chat_id, zerone_session_id, platform_message_id, purpose, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, params.channelType, params.chatId, params.zeroneSessionId, params.platformMessageId, params.purpose || 'response', now);
}

export function getOutboundRefs(zeroneSessionId: string): Array<{
  id: string;
  channelType: ChannelType;
  chatId: string;
  platformMessageId: string;
  purpose: string;
  createdAt: string;
}> {
  const db = getDb();
  const rows = db.prepare(
    'SELECT * FROM channel_outbound_refs WHERE zerone_session_id = ? ORDER BY created_at DESC'
  ).all(zeroneSessionId) as Array<{
    id: string; channel_type: string; chat_id: string; zerone_session_id: string;
    platform_message_id: string; purpose: string; created_at: string;
  }>;
  return rows.map(r => ({
    id: r.id,
    channelType: r.channel_type as ChannelType,
    chatId: r.chat_id,
    platformMessageId: r.platform_message_id,
    purpose: r.purpose,
    createdAt: r.created_at,
  }));
}

export function insertAuditLog(params: {
  channelType: ChannelType;
  chatId: string;
  direction: 'inbound' | 'outbound';
  messageId?: string;
  summary?: string;
}): void {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT INTO channel_audit_logs (id, channel_type, chat_id, direction, message_id, summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, params.channelType, params.chatId, params.direction, params.messageId || '', params.summary || '', now);
}

export function getAuditLogs(channelType: ChannelType, chatId: string, limit: number = 50): Array<{
  id: string;
  channelType: ChannelType;
  chatId: string;
  direction: 'inbound' | 'outbound';
  messageId: string;
  summary: string;
  createdAt: string;
}> {
  const db = getDb();
  const rows = db.prepare(
    'SELECT * FROM channel_audit_logs WHERE channel_type = ? AND chat_id = ? ORDER BY created_at DESC LIMIT ?'
  ).all(channelType, chatId, limit) as Array<{
    id: string; channel_type: string; chat_id: string; direction: string;
    message_id: string; summary: string; created_at: string;
  }>;
  return rows.map(r => ({
    id: r.id,
    channelType: r.channel_type as ChannelType,
    chatId: r.chat_id,
    direction: r.direction as 'inbound' | 'outbound',
    messageId: r.message_id,
    summary: r.summary,
    createdAt: r.created_at,
  }));
}

export function insertPermissionLink(params: {
  permissionRequestId: string;
  channelType: ChannelType;
  chatId: string;
  messageId: string;
  toolName?: string;
  suggestions?: string;
}): void {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  db.prepare(
    `INSERT INTO channel_permission_links (id, permission_request_id, channel_type, chat_id, message_id, tool_name, suggestions, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, params.permissionRequestId, params.channelType, params.chatId, params.messageId, params.toolName || '', params.suggestions || '', now);
}

export function getPermissionLink(permissionRequestId: string): {
  id: string;
  permissionRequestId: string;
  channelType: ChannelType;
  chatId: string;
  messageId: string;
  toolName: string;
  suggestions: string;
  resolved: boolean;
  createdAt: string;
} | undefined {
  const db = getDb();
  const row = db.prepare(
    'SELECT * FROM channel_permission_links WHERE permission_request_id = ?'
  ).get(permissionRequestId) as {
    id: string; permission_request_id: string; channel_type: string;
    chat_id: string; message_id: string; tool_name: string;
    suggestions: string; resolved: number; created_at: string;
  } | undefined;
  if (!row) return undefined;
  return {
    id: row.id,
    permissionRequestId: row.permission_request_id,
    channelType: row.channel_type as ChannelType,
    chatId: row.chat_id,
    messageId: row.message_id,
    toolName: row.tool_name,
    suggestions: row.suggestions,
    resolved: row.resolved === 1,
    createdAt: row.created_at,
  };
}

export function markPermissionLinkResolved(permissionRequestId: string): boolean {
  const db = getDb();
  const result = db.prepare(
    'UPDATE channel_permission_links SET resolved = 1 WHERE permission_request_id = ? AND resolved = 0'
  ).run(permissionRequestId);
  return result.changes > 0;
}
