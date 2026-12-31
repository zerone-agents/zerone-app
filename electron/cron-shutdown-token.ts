import { randomBytes } from 'node:crypto';

/** Only the dev launcher shares a token with an independently started Next server. */
export function consumeCronShutdownToken(
  env: Record<string, string | undefined>,
  packaged: boolean,
): string {
  const shared = env.ZERONE_CRON_SHUTDOWN_TOKEN;
  // Keep the token out of processes subsequently launched by Electron.
  delete env.ZERONE_CRON_SHUTDOWN_TOKEN;
  if (!packaged && shared && /^[0-9a-f]{64}$/i.test(shared)) return shared;
  return randomBytes(32).toString('hex');
}
