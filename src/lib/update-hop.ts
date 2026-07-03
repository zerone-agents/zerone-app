export interface UpdateHopConfig {
  floorVersion: string;
  nextFeedUrl: string;
}

/**
 * Disabled in 1.0.0+. Only the 0.8.0 build carried the gate so it could
 * switch to the "next" feed once its DB migration had solidified the
 * schema. Past 0.8.0 the default feed points where we want it.
 */
export const UPDATE_HOP: UpdateHopConfig | null = null;

export function decideNextFeed(
  appVersion: string,
  dbReady: boolean,
  hop: UpdateHopConfig | null,
): string | null {
  if (!hop) return null;
  if (appVersion !== hop.floorVersion) return null;
  if (!dbReady) return null;
  return hop.nextFeedUrl;
}
