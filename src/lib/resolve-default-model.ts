export interface ResolvedModel {
  model: string;
  provider_id: string;
}

interface ModelGroup {
  provider_id: string;
  models: Array<{ value: string }>;
}

export async function resolveDefaultModel(): Promise<ResolvedModel> {
  const fallback: ResolvedModel = {
    model: localStorage.getItem('yione:last-model') || 'sonnet',
    provider_id: localStorage.getItem('yione:last-provider-id') || '',
  };

  try {
    const [modelsRes, globalRes] = await Promise.all([
      fetch('/api/providers/models'),
      fetch('/api/providers/options?providerId=__global__'),
    ]);

    const modelsData = modelsRes.ok ? await modelsRes.json() : null;
    const globalData = globalRes.ok ? await globalRes.json() : null;

    if (!modelsData?.groups || modelsData.groups.length === 0) return fallback;

    const groups = modelsData.groups as ModelGroup[];
    const globalDefaultModel = globalData?.options?.default_model || '';
    const globalDefaultProvider = globalData?.options?.default_model_provider || '';

    // Case 1: both provider and model are set and valid
    if (globalDefaultModel && globalDefaultProvider) {
      const targetGroup = groups.find(g => g.provider_id === globalDefaultProvider);
      const modelValid = targetGroup?.models.some(m => m.value === globalDefaultModel);
      if (modelValid) {
        return { model: globalDefaultModel, provider_id: globalDefaultProvider };
      }
    }

    // Case 2: provider is set but model was cleared
    // -> use that provider's first available model
    if (globalDefaultProvider && !globalDefaultModel) {
      const targetGroup = groups.find(g => g.provider_id === globalDefaultProvider);
      if (targetGroup?.models?.length) {
        return { model: targetGroup.models[0].value, provider_id: globalDefaultProvider };
      }
    }

    // Case 3: no global default - use localStorage, validate against provider's list
    const savedProvider = localStorage.getItem('yione:last-provider-id') || '';
    const savedModel = localStorage.getItem('yione:last-model') || '';
    const validProvider = groups.find(g => g.provider_id === savedProvider);
    const resolvedGroup = validProvider || groups[0];
    const resolvedPid = resolvedGroup?.provider_id || '';

    let model = savedModel;
    if (resolvedGroup?.models?.length > 0) {
      const validModel = savedModel && resolvedGroup.models.some(m => m.value === savedModel);
      if (!validModel) {
        model = resolvedGroup.models[0].value;
      }
    }

    return { model, provider_id: resolvedPid };
  } catch {
    return fallback;
  }
}
