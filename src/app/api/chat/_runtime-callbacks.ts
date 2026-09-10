import { getSession, setSessionRuntimeStatus } from '@/lib/db';
import type { AgentStreamOptions } from '@/types';

/** Callbacks shared by the SDK producer and the chat route. */
export function createRuntimeCallbacks(sessionId: string): Required<Pick<AgentStreamOptions, 'onRuntimeStatusChange' | 'onSafeBoundary'>> {
  return {
    onRuntimeStatusChange: (status: string) => {
      try {
        if (getSession(sessionId)?.runtime_status !== 'steering') {
          setSessionRuntimeStatus(sessionId, status);
        }
      } catch { /* best effort */ }
    },
    // SDK-safe interruption is not an application persistence barrier. Only
    // collector completion may release the lock and return the session to idle.
    onSafeBoundary: () => getSession(sessionId)?.runtime_status === 'steering',
  };
}
