import type {
  LastConversationConfig,
  PermissionProfile,
  ProviderModelGroup,
} from '@/types';

export interface NewChatAgentConfigSelection {
  providerId: string;
  modelSelectionId: string;
  model: string;
  effort: string | undefined;
  permissionProfile: PermissionProfile;
  usedLastModelConfig: boolean;
}

interface ResolveNewChatAgentConfigInput {
  lastUsed?: LastConversationConfig;
  providerGroups: ProviderModelGroup[];
  globalDefault: {
    providerId: string;
    modelSelectionId: string;
    model: string;
  };
}

export function restoreNewChatPermissionProfile(profile: PermissionProfile | undefined): PermissionProfile {
  if (profile === 'full_access') return 'relaxed';
  if (profile === 'relaxed') return 'relaxed';
  return 'default';
}

export function resolveNewChatAgentConfig({
  lastUsed,
  providerGroups,
  globalDefault,
}: ResolveNewChatAgentConfigInput): NewChatAgentConfigSelection {
  const permissionProfile = restoreNewChatPermissionProfile(lastUsed?.permissionProfile);
  const providerGroup = lastUsed
    ? providerGroups.find((group) => group.provider_id === lastUsed.providerId)
    : undefined;
  const modelEntry = providerGroup?.models.find((entry) => (
    entry.selectionId === lastUsed?.modelSelectionId && entry.value === lastUsed.model
  ));
  const restoredEffort = lastUsed?.effort && modelEntry?.efforts?.includes(lastUsed.effort)
    ? lastUsed.effort
    : undefined;

  if (lastUsed && modelEntry) {
    return {
      providerId: lastUsed.providerId,
      modelSelectionId: lastUsed.modelSelectionId,
      model: lastUsed.model,
      effort: restoredEffort,
      permissionProfile,
      usedLastModelConfig: true,
    };
  }

  return {
    providerId: globalDefault.providerId,
    modelSelectionId: globalDefault.modelSelectionId,
    model: globalDefault.model,
    effort: undefined,
    permissionProfile,
    usedLastModelConfig: false,
  };
}
