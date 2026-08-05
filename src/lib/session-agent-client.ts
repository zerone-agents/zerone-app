import { getSessionCache, setSessionCache } from './session-cache';
import type { PermissionProfile } from '@/types';

interface SessionAgentConversationConfig {
  providerId: string;
  modelSelectionId: string;
  model: string;
  effort?: string;
  permissionProfile: PermissionProfile;
}

export async function persistSessionAgent(
  sessionId: string,
  agentId: string | null,
  config?: SessionAgentConversationConfig,
): Promise<boolean> {
  try {
    const response = await fetch(`/api/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agent_id: agentId ?? '',
        ...(config ? {
          provider_id: config.providerId,
          model_selection_id: config.modelSelectionId,
          model: config.model,
          effort: config.effort ?? '',
          permission_profile: config.permissionProfile,
        } : {}),
      }),
    });
    if (!response.ok) return false;
    const cached = getSessionCache(sessionId);
    if (cached) {
      setSessionCache(sessionId, {
        ...cached,
        sessionInfo: {
          ...cached.sessionInfo,
          agentId: agentId ?? '',
        },
        cachedAt: Date.now(),
      });
    }
    return true;
  } catch {
    return false;
  }
}
