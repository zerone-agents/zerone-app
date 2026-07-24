"use client";

import { useCallback, useEffect, useState } from 'react';

export function useMemoryFootprintsUnread() {
  const [hasUnread, setHasUnread] = useState(false);
  const reload = useCallback(async () => {
    const response = await fetch('/api/memory/audit?unread=true');
    if (!response.ok) return;
    const data = await response.json() as { unread?: boolean };
    setHasUnread(data.unread === true);
  }, []);

  useEffect(() => {
    const initialReloadId = window.setTimeout(() => { void reload(); }, 0);
    const intervalId = window.setInterval(() => { void reload(); }, 10_000);
    const handleChanged = () => { void reload(); };
    window.addEventListener('memory-footprints-changed', handleChanged);
    return () => {
      window.clearTimeout(initialReloadId);
      window.clearInterval(intervalId);
      window.removeEventListener('memory-footprints-changed', handleChanged);
    };
  }, [reload]);

  return { hasUnread, reload };
}
