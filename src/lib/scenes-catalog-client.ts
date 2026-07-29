'use client';

import type { RemoteScene } from '@/types';
import { ipcFetch } from '@/lib/ipc-fetch';

export function shouldSyncScenes(scenes: RemoteScene[]): boolean {
  return scenes.length > 0;
}

/**
 * Orchestrate scenes catalog sync from the client side.
 *
 * The Electron IPC bridge (with JWT auth) is only available client-side,
 * so the client fetches remote scenes via `ipcFetch` and POSTs the data
 * to the server route which writes to SQLite.
 *
 * Returns true on success, false on any failure (existing cache is preserved).
 */
export async function syncScenesRemotely(): Promise<boolean> {
  let remoteScenes: RemoteScene[] | null = null;

  try {
    const result = await ipcFetch('/api/v1/scenes');
    if (!result) {
      console.warn('[scenes-sync] ipcFetch returned null');
      return false;
    }
    const json = result as { success?: boolean; data?: unknown };
    if (json.success !== true || !Array.isArray(json.data)) {
      // Some backends return the array directly without { success, data } wrapper.
      if (Array.isArray((result as unknown[]))) {
        remoteScenes = result as unknown as RemoteScene[];
      } else {
        console.warn('[scenes-sync] unexpected response format', json);
        return false;
      }
    } else {
      remoteScenes = json.data as RemoteScene[];
    }
  } catch (err) {
    console.warn('[scenes-sync] remote fetch failed', err);
    return false;
  }

  if (!remoteScenes || !shouldSyncScenes(remoteScenes)) {
    console.warn('[scenes-sync] remote returned no scenes; preserving cached scenes');
    return false;
  }

  try {
    const res = await fetch('/api/scenes/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenes: remoteScenes }),
    });
    if (!res.ok) {
      console.warn('[scenes-sync] server write failed', res.status);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('[scenes-sync] server write errored', err);
    return false;
  }
}
