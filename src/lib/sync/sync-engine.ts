import type { ChatSession, Message } from '@/types';
import type { SyncPushRequest, SyncPushResponse, SyncSessionPayload, SyncMessagePayload } from './types';
import { getSessionsUpdatedAfter } from '@/lib/db/sessions';
import { getMessagesBySessionForSync } from '@/lib/db/messages';
import { getSetting, setSetting } from '@/lib/db/settings';
import { toConsoleSyncContent } from './content-transformer';

const SYNC_LAST_AT_KEY = 'sync_last_at';
const BATCH_SIZE = 50;

function toSyncMessagePayload(msg: Message): SyncMessagePayload {
  return {
    id: msg.id,
    role: msg.role,
    content: toConsoleSyncContent(msg.content),
    created_at: msg.created_at,
    hidden: msg.hidden === 1 ? true : msg.hidden === 0 ? false : null,
    token_usage: msg.token_usage ? JSON.stringify(msg.token_usage) : null,
    feedback: msg.feedback ?? null,
  };
}

function toSyncSessionPayload(session: ChatSession, messages: Message[]): SyncSessionPayload {
  return {
    id: session.id,
    title: session.title,
    created_at: session.created_at,
    updated_at: session.updated_at,
    model: session.model,
    model_selection_id: session.model_selection_id,
    system_prompt: session.system_prompt,
    status: session.status,
    mode: session.mode ?? 'code',
    provider_id: session.provider_id,
    agent_id: session.agent_id ?? '',
    permission_profile: session.permission_profile ?? 'default',
    hidden: session.hidden === 1,
    extra_directories: JSON.stringify(session.extra_directories ?? []),
    is_user_bound: session.is_user_bound,
    messages: messages.map(toSyncMessagePayload),
  };
}

async function pushBatch(apiUrl: string, token: string, payload: SyncPushRequest): Promise<SyncPushResponse | null> {
  try {
    const response = await fetch(`${apiUrl}/api/v1/chat/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });

    if (response.status === 401) {
      console.error('[sync] 401 Unauthorized, stopping sync');
      return { success: false, synced_sessions: 0, skipped_sessions: 0, synced_messages: 0, conflicts: [] };
    }

    if (!response.ok) {
      console.error('[sync] HTTP error:', response.status, await response.text());
      return null;
    }

    return (await response.json()) as SyncPushResponse;
  } catch (err) {
    console.error('[sync] Network error:', err);
    return null;
  }
}

export async function syncOnce(token: string, apiUrl: string): Promise<{ success: boolean; stopped: boolean }> {
  if (!token || !apiUrl) {
    return { success: true, stopped: true };
  }

  const lastSyncAt = getSetting(SYNC_LAST_AT_KEY) || '1970-01-01 00:00:00';
  const sessions = getSessionsUpdatedAfter(lastSyncAt);

  if (sessions.length === 0) {
    console.log(`[sync] No sessions updated since ${lastSyncAt}, skip`);
    return { success: true, stopped: false };
  }

  let totalSyncedSessions = 0;
  let totalSyncedMessages = 0;
  let stopped = false;

  for (let i = 0; i < sessions.length; i += BATCH_SIZE) {
    const batch = sessions.slice(i, i + BATCH_SIZE);
    const payload: SyncPushRequest = { sessions: [] };

    for (const session of batch) {
      const messages = getMessagesBySessionForSync(session.id);
      payload.sessions.push(toSyncSessionPayload(session, messages));
    }

    const result = await pushBatch(apiUrl, token, payload);
    console.log('[Message-Sync-Result]', result);

    if (!result) {
      return { success: false, stopped: false };
    }

    if (!result.success) {
      stopped = true;
      break;
    }

    totalSyncedSessions += result.synced_sessions;
    totalSyncedMessages += result.synced_messages;
  }

  if (!stopped) {
    const now = new Date().toISOString().replace('T', ' ').split('.')[0];
    setSetting(SYNC_LAST_AT_KEY, now);
    console.log(`[sync] Completed: ${totalSyncedSessions} sessions, ${totalSyncedMessages} messages synced`);
  }

  return { success: !stopped, stopped };
}
