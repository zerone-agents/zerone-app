export interface UpdateHopConfig {
  floorVersion: string;
  nextFeedUrl: string;
}

export const UPDATE_HOP: UpdateHopConfig | null = {
  floorVersion: '0.8.0',
  nextFeedUrl: 'https://cos.yioneai.cn/updates/next/',
};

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
