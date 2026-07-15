import { getSessionCache, setSessionCache } from './session-cache';

export async function persistSessionAgent(sessionId: string, agentId: string | null): Promise<boolean> {
  try {
    const response = await fetch(`/api/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: agentId ?? '' }),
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
