import type Database from 'better-sqlite3';
import type { LastConversationConfig, PermissionProfile } from '@/types';
import { getDb } from './connection';

interface LastConversationConfigRow {
  agent_id: string;
  provider_id: string;
  model_selection_id: string;
  model: string;
  effort: string;
  permission_profile: string;
  updated_at: string;
}

export interface LastConversationConfigInput {
  agentId: string;
  providerId: string;
  modelSelectionId: string;
  model: string;
  effort: string;
  permissionProfile: PermissionProfile;
}

function parsePermissionProfile(value: string): PermissionProfile {
  if (value === 'relaxed' || value === 'full_access') return value;
  return 'default';
}

function parseRow(row: LastConversationConfigRow): LastConversationConfig {
  return {
    agentId: row.agent_id,
    providerId: row.provider_id,
    modelSelectionId: row.model_selection_id,
    model: row.model,
    effort: row.effort,
    permissionProfile: parsePermissionProfile(row.permission_profile),
    updatedAt: row.updated_at,
  };
}

export function writeLastConversationConfig(
  db: Database.Database,
  config: LastConversationConfigInput,
): void {
  db.prepare(`
    INSERT INTO last_conversation_config (
      id, agent_id, provider_id, model_selection_id, model, effort, permission_profile, updated_at
    ) VALUES (1, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      agent_id = excluded.agent_id,
      provider_id = excluded.provider_id,
      model_selection_id = excluded.model_selection_id,
      model = excluded.model,
      effort = excluded.effort,
      permission_profile = excluded.permission_profile,
      updated_at = excluded.updated_at
  `).run(
    config.agentId,
    config.providerId,
    config.modelSelectionId,
    config.model,
    config.effort,
    config.permissionProfile,
  );
}

export function setLastConversationConfig(config: LastConversationConfigInput): void {
  writeLastConversationConfig(getDb(), config);
}

export function getLastConversationConfig(): LastConversationConfig | undefined {
  const row = getDb().prepare(`
    SELECT agent_id, provider_id, model_selection_id, model, effort, permission_profile, updated_at
    FROM last_conversation_config WHERE id = 1
  `).get() as LastConversationConfigRow | undefined;
  return row ? parseRow(row) : undefined;
}

export function updateLastConversationConfigFromSession(sessionId: string): void {
  const db = getDb();
  const session = db.prepare(`
    SELECT agent_id, provider_id, model_selection_id, model, effort, permission_profile, hidden
    FROM chat_sessions WHERE id = ?
  `).get(sessionId) as (LastConversationConfigRow & { hidden: number }) | undefined;
  if (!session || session.hidden !== 0 || !session.agent_id) return;

  writeLastConversationConfig(db, {
    agentId: session.agent_id,
    providerId: session.provider_id,
    modelSelectionId: session.model_selection_id,
    model: session.model,
    effort: session.effort,
    permissionProfile: parsePermissionProfile(session.permission_profile),
  });
}
