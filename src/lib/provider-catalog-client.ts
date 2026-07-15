'use client';

import type { RemoteProviderPreset } from '@/types';
import { ipcFetch, revealProviderKey } from '@/lib/ipc-fetch';

/**
 * Orchestrate provider catalog sync from the client side.
 *
 * The Electron IPC bridge (with JWT auth) is only available client-side,
 * so the client fetches remote presets via `ipcFetch` and POSTs the data
 * to the server route which writes to SQLite.
 *
 * Returns true on success, false on any failure (existing cache is preserved).
 */
export async function syncProviderCatalogRemotely(): Promise<boolean> {
  let remotePresets: RemoteProviderPreset[] | null = null;

  try {
    const result = await ipcFetch('/api/v1/providers');
    if (!result) {
      console.warn('[provider-catalog-sync] ipcFetch returned null');
      return false;
    }
    const json = result as { success?: boolean; data?: unknown };
    if (json.success !== true || !Array.isArray(json.data)) {
      console.warn('[provider-catalog-sync] unexpected response format', json);
      return false;
    }
    const presets = json.data as RemoteProviderPreset[];
    remotePresets = await Promise.all(presets.map(async (preset) => {
      const apiKey = await revealProviderKey(preset.id);
      return apiKey ? { ...preset, lockedApiKey: apiKey } : preset;
    }));
  } catch (err) {
    console.warn('[provider-catalog-sync] remote fetch failed', err);
    return false;
  }

  try {
    const res = await fetch('/api/providers/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presets: remotePresets }),
    });
    if (!res.ok) {
      console.warn('[provider-catalog-sync] server write failed', res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[provider-catalog-sync] server write errored', err);
    return false;
  }
}
