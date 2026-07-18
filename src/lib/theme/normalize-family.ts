const RETIRED_THEME_FAMILY_IDS: Record<string, string> = {
  anthropic: 'default',
};

/** Map retired persisted theme IDs to their current replacement. */
export function normalizeThemeFamilyId(id: string | undefined): string | undefined {
  return id === undefined ? undefined : (RETIRED_THEME_FAMILY_IDS[id] ?? id);
}
