import type { ProviderModelGroup } from '@/types';

export const CRON_MODEL_UNAVAILABLE = 'CRON_MODEL_UNAVAILABLE' as const;

export class CronModelUnavailableError extends Error {
  readonly code = CRON_MODEL_UNAVAILABLE;

  constructor(message: string) {
    super(message);
    this.name = 'CronModelUnavailableError';
  }
}

export interface CronModelSelection {
  providerId: string;
  model: string;
  selectionId: string;
}

export interface ResolvedCronModelSelection extends CronModelSelection {
  /** True only for the unconfirmed catalogue-first display candidate. */
  provisional: boolean;
}

export interface CronModelBinding {
  providerId?: string;
  model?: string;
  modelSelectionId?: string;
}

export interface CronModelDefault {
  providerId?: string;
  model?: string;
  selectionId?: string;
}

export interface ResolveCronModelSelectionOptions {
  providerGroups: ProviderModelGroup[];
  manual?: CronModelSelection | null;
  taskBinding?: CronModelBinding | null;
  defaultSetting?: CronModelDefault | null;
}

function normalize(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function hasSelection(value: { providerId?: string; model?: string; selectionId?: string } | null | undefined): boolean {
  if (!value) return false;
  return Boolean(normalize(value.providerId) || normalize(value.model) || normalize(value.selectionId));
}

export function getCronModelSelectionValue(providerId: string, selectionId: string): string {
  return JSON.stringify([providerId, selectionId]);
}

function findCatalogSelection(
  providerGroups: ProviderModelGroup[],
  target: { providerId?: string; model?: string; selectionId?: string },
  strictProvider: boolean,
): CronModelSelection | null {
  const providerId = normalize(target.providerId);
  const model = normalize(target.model);
  const selectionId = normalize(target.selectionId);
  if (!providerId && !model && !selectionId) return null;

  const searchGroups = providerId
    ? providerGroups.filter((group) => group.provider_id === providerId)
    : providerGroups;
  if (providerId && strictProvider && searchGroups.length === 0) return null;

  const candidates = searchGroups.flatMap((group) => group.models.map((entry) => ({
    providerId: group.provider_id,
    model: entry.value,
    selectionId: entry.selectionId,
  })));

  if (model) {
    const exact = candidates.find((candidate) => (
      candidate.model === model
      && (!selectionId || candidate.selectionId === selectionId)
    ));
    if (exact) return exact;
    const byModel = candidates.find((candidate) => candidate.model === model);
    if (byModel) return byModel;
  } else if (selectionId) {
    const bySelection = candidates.find((candidate) => candidate.selectionId === selectionId);
    if (bySelection) return bySelection;
  } else if (providerId) {
    return candidates[0] ?? null;
  }

  if (providerId && !strictProvider) {
    // Saved defaults may point at a retired provider while the same model is
    // still available elsewhere in the confirmed catalogue.
    return findCatalogSelection(providerGroups, { model, selectionId }, false);
  }
  return null;
}

/**
 * Resolve the effective Cron task model with one deterministic priority:
 * manual selection > task's original binding > confirmed settings default >
 * provisional catalogue-first fallback. The returned triple always comes from
 * a single source (or a matching catalogue entry), so provider/model/selection
 * id can never be mixed across sources.
 */
export function resolveCronModelSelection({
  providerGroups,
  manual,
  taskBinding,
  defaultSetting,
}: ResolveCronModelSelectionOptions): ResolvedCronModelSelection | null {
  if (hasSelection(manual)) {
    const manualSelection = manual as CronModelSelection;
    return {
      providerId: normalize(manualSelection.providerId),
      model: normalize(manualSelection.model),
      selectionId: normalize(manualSelection.selectionId),
      provisional: false,
    };
  }

  if (hasSelection(taskBinding)) {
    const bound = {
      providerId: normalize(taskBinding?.providerId),
      model: normalize(taskBinding?.model),
      selectionId: normalize(taskBinding?.modelSelectionId),
    };
    // An explicitly bound selection id is identity-bearing: never silently swap
    // it for a same-named model variant just because the catalogue is narrower.
    if (bound.selectionId) {
      return { ...bound, provisional: false };
    }
    const resolved = findCatalogSelection(providerGroups, bound, true);
    if (resolved) return { ...resolved, provisional: false };
    return { ...bound, provisional: false };
  }

  if (hasSelection(defaultSetting)) {
    const resolved = findCatalogSelection(providerGroups, {
      providerId: defaultSetting?.providerId,
      model: defaultSetting?.model,
      selectionId: defaultSetting?.selectionId,
    }, false);
    if (resolved) return { ...resolved, provisional: false };
    return {
      providerId: normalize(defaultSetting?.providerId),
      model: normalize(defaultSetting?.model),
      selectionId: normalize(defaultSetting?.selectionId),
      provisional: false,
    };
  }

  for (const group of providerGroups) {
    const first = group.models[0];
    if (first) {
      return {
        providerId: group.provider_id,
        model: first.value,
        selectionId: first.selectionId,
        provisional: true,
      };
    }
  }
  return null;
}

export function getCronBoundModelFallbackOption(
  providerGroups: ProviderModelGroup[],
  selected: CronModelSelection | null | undefined,
  taskBinding: CronModelBinding | null | undefined,
  unavailableLabel: string,
): { value: string; label: string } | null {
  if (!selected || !taskBinding) return null;
  const bindingProvider = normalize(taskBinding.providerId);
  const bindingModel = normalize(taskBinding.model);
  const bindingSelection = normalize(taskBinding.modelSelectionId);
  if (!bindingProvider || !bindingModel || !bindingSelection) return null;
  if (
    normalize(selected.providerId) !== bindingProvider
    || normalize(selected.model) !== bindingModel
    || normalize(selected.selectionId) !== bindingSelection
  ) return null;
  const exists = providerGroups.some((group) => (
    group.provider_id === bindingProvider
    && group.models.some((entry) => entry.value === bindingModel && entry.selectionId === bindingSelection)
  ));
  if (exists) return null;
  const providerName = providerGroups.find((group) => group.provider_id === bindingProvider)?.provider_name || bindingProvider;
  return {
    value: getCronModelSelectionValue(bindingProvider, bindingSelection),
    label: `${providerName} / ${bindingModel} / ${bindingSelection} (${unavailableLabel})`,
  };
}

export function getCronModelSubmitFields(selection: (CronModelSelection & { provisional?: boolean }) | null): {
  providerId?: string;
  model?: string;
  modelSelectionId?: string;
} {
  if (!selection) return {};
  // Catalogue-first is only a placeholder for display. Persisting it before the
  // settings request confirms the global default would freeze the wrong default
  // into the task. Omit it and let execution-time provider resolution apply the
  // confirmed global default (same provider/model/selection triple).
  if (selection.provisional) return {};
  const providerId = normalize(selection.providerId);
  const model = normalize(selection.model);
  const modelSelectionId = normalize(selection.selectionId);
  if (!providerId || !model) return {};
  return {
    providerId,
    model,
    ...(modelSelectionId ? { modelSelectionId } : {}),
  };
}
