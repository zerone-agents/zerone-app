import { getSetting, setSetting } from '../db/settings';
import { getProvider } from '../provider-service';
import { resolveForAgentRuntime, type ResolvedProvider } from '../provider-resolver';

const SETTINGS_KEY = 'memory_system_settings';

export interface MemorySettings {
  model: { providerId: string; modelId: string } | null;
  dreamingPrompt: string;
  summaryPrompt: string;
}

export function readMemorySettings(): MemorySettings {
  const saved = getSetting(SETTINGS_KEY);
  return saved
    ? JSON.parse(saved) as MemorySettings
    : { model: null, dreamingPrompt: '', summaryPrompt: '' };
}

export function saveMemorySettings(settings: MemorySettings): void {
  setSetting(SETTINGS_KEY, JSON.stringify({
    model: settings.model,
    dreamingPrompt: settings.dreamingPrompt.trim(),
    summaryPrompt: settings.summaryPrompt.trim(),
  }));
}

export class MemoryModelConfigurationError extends Error {
  override name = 'MemoryModelConfigurationError';
}

export function resolveMemoryModel(settings: MemorySettings): ResolvedProvider {
  if (!settings.model) return resolveForAgentRuntime();
  const { providerId, modelId } = settings.model;
  const provider = getProvider(providerId);
  if (provider) {
    const resolved = resolveForAgentRuntime(provider, { model: modelId });
    if (resolved.model === modelId && resolved.hasCredentials
      && resolved.availableModels.some((entry) => entry.modelId === modelId)) {
      return resolved;
    }
  }
  throw new MemoryModelConfigurationError(`Selected memory model is unavailable: ${providerId}/${modelId}`);
}
