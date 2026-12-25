import { getExpandedPath } from './platform';

const HOST_RUNTIME_ENV_KEYS = new Set([
  'HOSTNAME',
  'NEXT_RUNTIME',
  'NODE_ENV',
  'PORT',
  'TURBOPACK',
  'ZERONE',
  'ZERONE_CRON_SHUTDOWN_TOKEN',
  'ZERONE_DATA_DIR',
  'ZERONE_WS_PORT',
  'ZERONE_MAIN_CONTROL_PORT',
  'ZERONE_MAIN_CONTROL_TOKEN',
]);

/**
 * Build the environment exposed to SDK-owned Bash/Grep subprocesses.
 *
 * The Next.js server needs these runtime variables itself, but forwarding them
 * into an agent command can both break nested Next.js projects and expose
 * internal control credentials. User shell variables remain available.
 */
export function buildToolSubprocessEnv(
  source: Record<string, string | undefined> = process.env,
  expandedPath: string = getExpandedPath(),
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (
      value !== undefined
      && !key.startsWith('__NEXT_PRIVATE_')
      && !HOST_RUNTIME_ENV_KEYS.has(key)
    ) {
      env[key] = value;
    }
  }
  env.PATH = expandedPath;
  return env;
}
