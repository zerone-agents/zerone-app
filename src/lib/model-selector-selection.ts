interface ModelOptionIdentity {
  value: string;
  selectionId?: string;
}

/**
 * Resolve a persisted catalogue selection. `selectionId` identifies an alias,
 * while `value` remains the API-facing model ID. Older sessions have no
 * selection ID, so they intentionally resolve to the first matching model.
 */
export function getSelectedModelOptionIndex(
  options: readonly ModelOptionIdentity[],
  selectedModelId: string,
  selectedSelectionId?: string | null,
): number {
  if (selectedSelectionId) {
    const selectedIndex = options.findIndex((option) => (
      option.value === selectedModelId
      && (
        option.selectionId === selectedSelectionId
        || (!option.selectionId && option.value === selectedSelectionId)
      )
    ));
    if (selectedIndex >= 0) return selectedIndex;
  }

  return options.findIndex((option) => option.value === selectedModelId);
}

export function getSelectedModelOption<T extends ModelOptionIdentity>(
  options: readonly T[],
  selectedModelId: string,
  selectedSelectionId?: string | null,
): T | undefined {
  const index = getSelectedModelOptionIndex(options, selectedModelId, selectedSelectionId);
  return index >= 0 ? options[index] : undefined;
}

export function getModelDisplayLabel(
  option: { label?: string } | undefined,
  cachedDisplayName: string | undefined,
  modelId: string,
): string {
  if (!modelId) return '';
  return option?.label || cachedDisplayName || modelId;
}
