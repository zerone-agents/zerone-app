'use client';

import { useEffect } from 'react';

export function useSessionSearchStateBroadcast(sessionId: string, open: boolean) {
  useEffect(() => {
    const publish = (nextOpen: boolean) => {
      window.dispatchEvent(new CustomEvent('session-search-state-changed', {
        detail: { sessionId, open: nextOpen },
      }));
    };
    publish(open);
    return () => publish(false);
  }, [sessionId, open]);
}
