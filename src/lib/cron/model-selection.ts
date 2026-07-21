export function getCronModelSelectionValue(providerId: string, selectionId: string): string {
  return JSON.stringify([providerId, selectionId]);
}
