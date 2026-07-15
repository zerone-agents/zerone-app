'use client';

/**
 * Fetch via Electron IPC proxy (avoids CORS, attaches JWT auth).
 * Returns parsed JSON data, or null on failure.
 */
export async function ipcFetch(path: string): Promise<unknown | null> {
  const agentsApi = window.electronAPI?.agents;
  if (!agentsApi?.fetch) {
    console.warn('[ipcFetch] electronAPI.agents.fetch not available');
    return null;
  }
  try {
    const result = (await agentsApi.fetch(path)) as {
      ok: boolean;
      status: number;
      data: unknown;
    };
    if (!result.ok) {
      console.warn('[ipcFetch] IPC fetch failed:', path, result.status);
      return null;
    }
    return result.data;
  } catch (err) {
    console.error('[ipcFetch] IPC fetch error:', path, err);
    return null;
  }
}

/** Reveal a remote provider key through Electron's authenticated, fixed-path IPC handler. */
export async function revealProviderKey(providerId: number): Promise<string | null> {
  const agentsApi = window.electronAPI?.agents;
  if (!agentsApi?.revealProviderKey) {
    console.warn('[ipcFetch] provider key reveal is not available');
    return null;
  }
  try {
    const result = await agentsApi.revealProviderKey(providerId);
    if (!result.ok) {
      console.warn('[ipcFetch] provider key reveal failed:', providerId, result.status);
      return null;
    }
    const json = result.data as { success?: boolean; data?: { apiKey?: unknown } };
    return json.success === true && typeof json.data?.apiKey === 'string'
      ? json.data.apiKey
      : null;
  } catch (err) {
    console.error('[ipcFetch] provider key reveal errored:', providerId, err);
    return null;
  }
}
