export async function persistSessionAgent(sessionId: string, agentId: string | null): Promise<boolean> {
  try {
    const response = await fetch(`/api/chat/sessions/${sessionId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent_id: agentId ?? '' }),
    });
    return response.ok;
  } catch {
    return false;
  }
}
