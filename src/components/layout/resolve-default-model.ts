export async function resolveDefaultModel(): Promise<{ model: string; provider_id: string; model_selection_id: string }> {
  const fallback = { model: '', provider_id: '', model_selection_id: '' };

  try {
    const [modelsRes, globalRes, lastConfigRes] = await Promise.all([
      fetch('/api/providers/models'),
      fetch('/api/providers/options?providerId=__global__'),
      fetch('/api/chat/last-config'),
    ]);

    const modelsData = modelsRes.ok ? await modelsRes.json() : null;
    const globalData = globalRes.ok ? await globalRes.json() : null;
    const lastConfigData = lastConfigRes.ok ? await lastConfigRes.json() : null;

    if (!modelsData?.groups || modelsData.groups.length === 0) return fallback;

    const groups = modelsData.groups as Array<{ provider_id: string; models: Array<{ value: string; selectionId?: string }> }>;
    const globalDefaultModel = globalData?.options?.default_model || '';
    const globalDefaultSelectionId = globalData?.options?.default_model_selection_id || '';
    const globalDefaultProvider = globalData?.options?.default_model_provider || '';
    const lastConfig = lastConfigData?.config as {
      providerId?: string;
      modelSelectionId?: string;
      model?: string;
    } | undefined;

    if (lastConfig?.providerId && lastConfig.model) {
      const targetGroup = groups.find(g => g.provider_id === lastConfig.providerId);
      if (targetGroup?.models.some(m => (
        m.value === lastConfig.model && m.selectionId === lastConfig.modelSelectionId
      ))) {
        return {
          model: lastConfig.model,
          provider_id: lastConfig.providerId,
          model_selection_id: lastConfig.modelSelectionId || lastConfig.model,
        };
      }
    }

    if (globalDefaultModel && globalDefaultProvider) {
      const targetGroup = groups.find(g => g.provider_id === globalDefaultProvider);
      if (targetGroup?.models.some(m => m.value === globalDefaultModel && m.selectionId === globalDefaultSelectionId)) {
        return { model: globalDefaultModel, provider_id: globalDefaultProvider, model_selection_id: globalDefaultSelectionId };
      }
    }

    if (globalDefaultProvider && !globalDefaultModel) {
      const targetGroup = groups.find(g => g.provider_id === globalDefaultProvider);
      if (targetGroup?.models?.length) {
        return {
          model: targetGroup.models[0].value,
          provider_id: globalDefaultProvider,
          model_selection_id: targetGroup.models[0].selectionId || targetGroup.models[0].value,
        };
      }
    }

    const resolvedGroup = groups[0];
    const resolvedPid = resolvedGroup?.provider_id || '';

    const model = resolvedGroup?.models[0]?.value || '';

    return {
      model,
      provider_id: resolvedPid,
      model_selection_id: resolvedGroup?.models[0]?.selectionId || model,
    };
  } catch {
    return fallback;
  }
}
