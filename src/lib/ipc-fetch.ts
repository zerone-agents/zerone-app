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
