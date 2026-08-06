import type { LastConversationConfig, PermissionProfile } from '@/types';

export interface LastConversationConfigSelection {
  agentId: string;
  providerId: string;
  modelSelectionId: string;
  model: string;
  effort?: string;
  permissionProfile: PermissionProfile;
}

export async function loadLastConversationConfig(): Promise<LastConversationConfig | undefined> {
  try {
    const response = await fetch('/api/chat/last-config');
    if (!response.ok) return undefined;
    const body = await response.json() as { config?: LastConversationConfig };
    return body.config;
  } catch {
    return undefined;
  }
}

export async function persistLastConversationConfig(
  config: LastConversationConfigSelection,
): Promise<LastConversationConfig | undefined> {
  try {
    const response = await fetch('/api/chat/last-config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...config, effort: config.effort ?? '' }),
    });
    if (!response.ok) return undefined;
    const body = await response.json() as { config?: LastConversationConfig };
    return body.config;
  } catch {
    return undefined;
  }
}
