export function getCronModelSelectionValue(providerId: string, model: string): string {
  return JSON.stringify([providerId, model]);
}
