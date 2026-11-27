import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { withSyncChanges } from '../sync/v2/changes';
import { withSessionMetadata } from '../sync/v2/metadata';
import { getDb } from './connection';
import { parseSession } from './utils';
import type { ChatSession, PermissionProfile } from '@/types';
import { getSetting, setSetting } from './settings';
import { writeLastConversationConfig } from './last-conversation-config';
import type Database from 'better-sqlite3';

function assertSDKScopePurged(db: Database.Database, id: string): void {
  if (db.prepare(`SELECT 1 FROM sdk_sessions WHERE deleted_at IS NULL AND
    (app_scope_id=? OR session_id IN (SELECT sdk_session_id FROM chat_sessions WHERE id=?)) LIMIT 1`).get(id,id)
    || db.prepare('SELECT 1 FROM sdk_generation_producers WHERE app_session_id=? AND ended=0 LIMIT 1').get(id)) {
    throw new Error('SDK scope requires purge before deleting App records');
  }
}

export function getAllSessions(): ChatSession[] {
  const db = getDb();
  return (db.prepare("SELECT * FROM chat_sessions WHERE hidden = 0 AND status = 'active' ORDER BY pinned DESC, updated_at DESC").all() as Record<string, unknown>[]).map(parseSession);
}

export function getArchivedSessions(limit?: number, offset = 0): ChatSession[] {
  const db = getDb();
  const query = "SELECT * FROM chat_sessions WHERE status = 'archived' ORDER BY updated_at DESC";
  const rows = limit === undefined
    ? db.prepare(query).all()
    : db.prepare(`${query} LIMIT ? OFFSET ?`).all(limit, offset);
  return (rows as Record<string, unknown>[]).map(parseSession);
}

export function getArchivedSessionsCount(): number {
  const row = getDb().prepare("SELECT COUNT(*) AS count FROM chat_sessions WHERE status = 'archived'").get() as { count: number };
  return row.count;
}

export function getSessionsUpdatedAfter(lastSyncAt: string): ChatSession[] {
  const db = getDb();
  return (db.prepare(
    // Both `updated_at` and the persisted sync watermark have second
    // precision. Include the boundary so an update made in the same second
    // as the previous checkpoint is retried instead of being lost forever.
    // Console sync is idempotent, so this can only replay a boundary row.
    'SELECT * FROM chat_sessions WHERE updated_at >= ? ORDER BY updated_at ASC'
  ).all(lastSyncAt) as Record<string, unknown>[]).map(parseSession);
}

export function getActiveSessions(): ChatSession[] {
  const db = getDb();
  return (db.prepare(
    "SELECT * FROM chat_sessions WHERE runtime_status IN ('running', 'waiting_permission') ORDER BY runtime_updated_at DESC"
  ).all() as Record<string, unknown>[]).map(parseSession);
}

export function getSession(id: string): ChatSession | undefined {
  const db = getDb();
  const row = db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? parseSession(row) : undefined;
}

export function createSession(
  title?: string,
  model?: string,
  appendSystemPrompt?: string,
  workingDirectory?: string,
  mode?: string,
  providerId?: string,
  permissionProfile?: string,
  agentId?: string,
  hidden?: boolean,
  modelSelectionId?: string,
  effort?: string,
  recordLastConversationConfig = false,
): ChatSession {
  const db = getDb();
  const id = crypto.randomBytes(16).toString('hex');
  const now = new Date().toISOString().replace('T', ' ').split('.')[0];
  const wd = workingDirectory || '';
  const projectName = wd ? path.basename(wd) : '';
  const isUserBound = wd ? 1 : 0;

  // Electron caches `os.homedir()` at process startup. Prefer HOME so callers
  // that intentionally provide an isolated environment (including tests) get
  // the same workspace root as the rest of the process.
  const homeDir = process.env.HOME || os.homedir();
  const workspaceDir = path.join(homeDir, '.zerone', 'workspace', id);
  try {
    fs.mkdirSync(workspaceDir, { recursive: true });
  } catch {
    // best effort
  }
  const sdkCwd = hidden && !wd ? workspaceDir : wd;

  const insertSession = db.prepare(
    'INSERT INTO chat_sessions (id, title, created_at, updated_at, model, model_selection_id, effort, system_prompt, working_directory, sdk_session_id, project_name, status, mode, sdk_cwd, provider_id, permission_profile, agent_id, hidden, workspace_directory, is_user_bound) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  withSyncChanges(db, changes => {
    changes.create(id, db.prepare('SELECT cutover_state FROM sdk_store_control').pluck().get() === 'active' ? 'native' : 'pending');
    insertSession.run(id, title || 'New Chat', now, now, model || '', modelSelectionId || '', effort || '', appendSystemPrompt || '', wd, '', projectName, 'active', mode || 'code', sdkCwd, providerId || '', permissionProfile || 'default', agentId || '', hidden ? 1 : 0, workspaceDir, isUserBound);

    if (recordLastConversationConfig && !hidden && agentId) {
      writeLastConversationConfig(db, {
        agentId,
        providerId: providerId || '',
        modelSelectionId: modelSelectionId || '',
        model: model || '',
        effort: effort || '',
        permissionProfile: (
          permissionProfile === 'relaxed' || permissionProfile === 'full_access'
            ? permissionProfile
            : 'default'
        ) as PermissionProfile,
      });
    }
  });

  return getSession(id)!;
}

export function getLatestSessionByWorkingDirectory(workingDirectory: string): ChatSession | undefined {
  const db = getDb();
  const row = db.prepare(
    'SELECT * FROM chat_sessions WHERE working_directory = ? ORDER BY updated_at DESC LIMIT 1'
  ).get(workingDirectory) as Record<string, unknown> | undefined;
  return row ? parseSession(row) : undefined;
}

export function deleteSession(id: string): boolean {
  const db = getDb();
  return withSyncChanges(db, changes => {
    assertSDKScopePurged(db,id);
    const result = db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(id);
    if (result.changes) changes.remove(id);
    return result.changes > 0;
  });
}

/**
 * Permanently remove all database state owned by a session.
 *
 * Most dependent rows cascade from chat_sessions. The remaining tables do not
 * declare a foreign key, so they must be cleared explicitly in the same
 * transaction before the owning session row is removed.
 */
export function purgeSessionDatabase(id: string): boolean {
  const db = getDb();
  return withSyncChanges(db, changes => {
    const sessionId = id;
    assertSDKScopePurged(db,id);
    db.prepare('DELETE FROM message_texts WHERE session_id = ?').run(sessionId);
    db.prepare('DELETE FROM channel_outbound_refs WHERE zerone_session_id = ?').run(sessionId);
    db.prepare('DELETE FROM cron_executions WHERE session_id = ?').run(sessionId);
    const result = db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(sessionId);
    if (result.changes) changes.remove(sessionId);
    return result.changes > 0;
  });
}

export function deleteAllSessions(): number {
  const db = getDb();
  return withSyncChanges(db, changes => {
    const ids = db.prepare('SELECT id FROM chat_sessions').pluck().all() as string[];
    for (const id of ids) assertSDKScopePurged(db,id);
    const result = db.prepare('DELETE FROM chat_sessions').run();
    for (const id of ids) changes.remove(id);
    return result.changes;
  });
}

export function updateSessionTimestamp(id: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    const now = new Date().toISOString().replace('T', ' ').split('.')[0];
    db.prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?').run(now, id);
  });
}

export function updateSessionTitle(id: string, title: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare('UPDATE chat_sessions SET title = ? WHERE id = ?').run(title, id);
  });
}

export function updateSdkSessionId(id: string, sdkSessionId: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare('UPDATE chat_sessions SET sdk_session_id = ? WHERE id = ?').run(sdkSessionId, id);
  });
}

export function updateSessionModel(id: string, model: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare('UPDATE chat_sessions SET model = ? WHERE id = ?').run(model, id);
  });
}

export function updateSessionModelSelectionId(id: string, selectionId: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare('UPDATE chat_sessions SET model_selection_id = ? WHERE id = ?').run(selectionId, id);
  });
}

export function updateSessionEffort(id: string, effort?: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare(
      'UPDATE chat_sessions SET effort = ? WHERE id = ? AND effort <> ?'
    ).run(effort || '', id, effort || '');
  });
}

export function updateSessionProvider(id: string, providerName: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare('UPDATE chat_sessions SET provider_name = ? WHERE id = ?').run(providerName, id);
  });
}

export function updateSessionProviderId(id: string, providerId: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare('UPDATE chat_sessions SET provider_id = ? WHERE id = ?').run(providerId, id);
  });
}

export function getDefaultProviderId(): string | undefined {
  const globalProvider = getSetting('global_default_model_provider');
  if (globalProvider) return globalProvider;
  return getSetting('default_provider_id') || undefined;
}

export function setDefaultProviderId(id: string): void {
  setSetting('default_provider_id', id);
  setSetting('global_default_model_provider', id);
  setSetting('global_default_model', '');
  setSetting('global_default_model_selection_id', '');
}

export function updateSessionWorkingDirectory(id: string, workingDirectory: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    const projectName = path.basename(workingDirectory);
    db.prepare('UPDATE chat_sessions SET working_directory = ?, sdk_cwd = ?, project_name = ?, sdk_session_id = ?, is_user_bound = 1 WHERE id = ?').run(workingDirectory, workingDirectory, projectName, '', id);
  });
}

/** Restore a legacy headless cron session to its auto-created temporary workspace. */
export function restoreSessionWorkspace(id: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare(
      "UPDATE chat_sessions SET working_directory = '', sdk_cwd = workspace_directory, project_name = '', is_user_bound = 0 WHERE id = ?"
    ).run(id);
  });
}

export function updateSessionMode(id: string, mode: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare('UPDATE chat_sessions SET mode = ? WHERE id = ?').run(mode, id);
  });
}

export function updateSessionPermissionProfile(id: string, profile: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare('UPDATE chat_sessions SET permission_profile = ? WHERE id = ?').run(profile, id);
  });
}

export function updateSessionPinned(id: string, pinned: boolean): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare('UPDATE chat_sessions SET pinned = ? WHERE id = ?').run(pinned ? 1 : 0, id);
  });
}

export function updateSessionAgentId(id: string, agentId: string): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare('UPDATE chat_sessions SET agent_id = ? WHERE id = ?').run(agentId, id);
  });
}

export function updateSessionStatus(id: string, status: 'active' | 'archived'): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare("UPDATE chat_sessions SET status = ?, pinned = CASE WHEN ? = 'archived' THEN 0 ELSE pinned END WHERE id = ?").run(status, status, id);
  });
}

export function updateSessionHidden(id: string, hidden: boolean): void {
  const db = getDb();
  withSessionMetadata(db, id, () => {
    db.prepare("UPDATE chat_sessions SET hidden = ?, updated_at = datetime('now') WHERE id = ?").run(hidden ? 1 : 0, id);
  });
}
