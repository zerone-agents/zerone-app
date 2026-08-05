interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

interface AgentsApiRequestDependencies {
  loadTokens: () => Promise<StoredTokens | null>;
  refreshAccessToken: () => Promise<{ success: boolean }>;
  fetch: typeof fetch;
  operation?: string;
  log?: {
    info: (event: string, metadata?: Record<string, unknown>) => void;
    warn: (event: string, metadata?: Record<string, unknown>) => void;
  };
}

export interface AgentsApiResult {
  ok: boolean;
  status: number;
  data: unknown;
}

const REFRESH_THRESHOLD_MS = 5 * 60_000;

async function parseResponse(response: Response): Promise<AgentsApiResult> {
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    // Some upstream failures have an empty or non-JSON body.
  }
  return { ok: response.ok, status: response.status, data };
}

export async function requestAgentsApi(
  url: string,
  init: RequestInit | undefined,
  dependencies: AgentsApiRequestDependencies,
): Promise<AgentsApiResult> {
  let tokens = await dependencies.loadTokens();
  if (!tokens) return { ok: false, status: 401, data: null };

  const operation = dependencies.operation || 'unknown';
  const refresh = async (reason: 'expiring' | 'unauthorized') => {
    dependencies.log?.info('token-refresh-started', { operation, reason });
    const result = await dependencies.refreshAccessToken();
    if (result.success) {
      dependencies.log?.info('token-refresh-succeeded', { operation, reason });
    } else {
      dependencies.log?.warn('token-refresh-failed', { operation, reason });
    }
    return result;
  };

  if (tokens.expiresAt < Date.now() + REFRESH_THRESHOLD_MS) {
    const refreshed = await refresh('expiring');
    if (!refreshed.success) return { ok: false, status: 401, data: null };
    tokens = await dependencies.loadTokens();
    if (!tokens) return { ok: false, status: 401, data: null };
  }

  const send = (accessToken: string) => dependencies.fetch(url, {
    ...init,
    headers: {
      ...Object.fromEntries(new Headers(init?.headers).entries()),
      Authorization: `Bearer ${accessToken}`,
    },
  });

  let response = await send(tokens.accessToken);
  if (response.status === 401) {
    dependencies.log?.warn('request-unauthorized', { operation });
    const refreshed = await refresh('unauthorized');
    if (!refreshed.success) return parseResponse(response);
    tokens = await dependencies.loadTokens();
    if (!tokens) return { ok: false, status: 401, data: null };
    response = await send(tokens.accessToken);
    dependencies.log?.info('request-retried', { operation, status: response.status });
  }

  const result = await parseResponse(response);
  if (!result.ok) {
    dependencies.log?.warn('request-failed', { operation, status: result.status });
  }
  return result;
}
