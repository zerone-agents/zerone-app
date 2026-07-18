interface ModelOptionIdentity {
  value: string;
}

export function getModelOptionKey(providerId: string, modelId: string, index: number): string {
  return `${providerId}::${modelId}::${index}`;
}

/**
 * The API-facing model ID can have multiple catalog aliases. Keep the chosen
 * catalog entry separate from that ID so the UI can show one exact selection.
 */
export function getSelectedModelOptionIndex(
  options: readonly ModelOptionIdentity[],
  providerId: string,
  selectedModelId: string,
  selectedOptionKey?: string | null,
): number {
  const selectedIndex = options.findIndex((option, index) => (
    option.value === selectedModelId
    && getModelOptionKey(providerId, option.value, index) === selectedOptionKey
  ));

  return selectedIndex >= 0
    ? selectedIndex
    : options.findIndex((option) => option.value === selectedModelId);
}

export function getSelectedModelOption<T extends ModelOptionIdentity>(
  options: readonly T[],
  providerId: string,
  selectedModelId: string,
  selectedOptionKey?: string | null,
): T | undefined {
  const index = getSelectedModelOptionIndex(
    options,
    providerId,
    selectedModelId,
    selectedOptionKey,
  );
  return index >= 0 ? options[index] : undefined;
}
