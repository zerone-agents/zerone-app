import type { LastConversationConfig } from '@/types';
import { restoreNewChatPermissionProfile } from '@/lib/new-chat-agent-config';

interface ProjectSessionFallback {
  agentId: string;
  providerId: string;
  modelSelectionId: string;
  model: string;
}

interface BuildProjectSessionRequestInput {
  workingDirectory: string;
  lastConfig?: LastConversationConfig;
  fallback: ProjectSessionFallback;
}

export function buildProjectSessionRequest({
  workingDirectory,
  lastConfig,
  fallback,
}: BuildProjectSessionRequestInput) {
  return {
    working_directory: workingDirectory,
    agent_id: lastConfig?.agentId ?? fallback.agentId,
    provider_id: lastConfig?.providerId ?? fallback.providerId,
    model_selection_id: lastConfig?.modelSelectionId ?? fallback.modelSelectionId,
    model: lastConfig?.model ?? fallback.model,
    effort: lastConfig?.effort ?? '',
    permission_profile: restoreNewChatPermissionProfile(lastConfig?.permissionProfile),
  };
}
