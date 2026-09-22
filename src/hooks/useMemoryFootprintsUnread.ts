"use client";

import { useCallback, useEffect, useState } from 'react';

interface MemoryAuditResponse {
  ok: boolean;
  json(): Promise<unknown>;
}

type MemoryAuditFetcher = (url: string) => Promise<MemoryAuditResponse>;

export async function readMemoryFootprintsUnread(
  fetcher: MemoryAuditFetcher = fetch,
): Promise<boolean | undefined> {
  try {
    const response = await fetcher('/api/memory/audit?unread=true');
    if (!response.ok) return undefined;
    const data = await response.json() as { unread?: boolean };
    return data.unread === true;
  } catch {
    return undefined;
  }
}

export function useMemoryFootprintsUnread() {
  const [hasUnread, setHasUnread] = useState(false);
  const reload = useCallback(async () => {
    const unread = await readMemoryFootprintsUnread();
    if (unread !== undefined) setHasUnread(unread);
  }, []);

  useEffect(() => {
    const initialReloadId = window.setTimeout(() => { void reload(); }, 0);
    const intervalId = window.setInterval(() => { void reload(); }, 10_000);
    const handleChanged = () => { void reload(); };
    window.addEventListener('memory-footprints-changed', handleChanged);
    window.addEventListener('app-settings-changed', handleChanged);
    return () => {
      window.clearTimeout(initialReloadId);
      window.clearInterval(intervalId);
      window.removeEventListener('memory-footprints-changed', handleChanged);
      window.removeEventListener('app-settings-changed', handleChanged);
    };
  }, [reload]);

  return { hasUnread, reload };
}
