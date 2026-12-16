'use client';

import { useEffect, useState } from 'react';

export function useTerminalCapabilities(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const api = window.electronAPI?.terminal;
    if (!api?.getCapabilities) return;
    void api.getCapabilities().then(result => {
      if (!cancelled) setAvailable(result.available);
    }).catch(() => {
      if (!cancelled) setAvailable(false);
    });
    return () => { cancelled = true; };
  }, []);
  return available;
}
