export const MAX_DOWNLOAD_RETRIES = 3;
export const RETRY_DELAY_MS = 5_000;

/**
 * Decide whether a failed download should be silently retried.
 *
 * Only retries errors that occur after an update has been confirmed
 * available (download-phase errors). Check-phase errors (e.g. network
 * down during `checkForUpdates`) must not trigger download retries.
 */
export function shouldRetry(
  hasUpdateAvailable: boolean,
  retryCount: number,
  maxRetries: number,
): boolean {
  return hasUpdateAvailable && retryCount < maxRetries;
}
