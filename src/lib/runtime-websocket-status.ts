import type { SessionStreamSnapshot } from '@/types';

import type { RuntimeWebSocketConnectionState } from './runtime-websocket-client';

export function shouldShowWebSocketReconnecting(
  phase: SessionStreamSnapshot['phase'] | undefined,
  connectionState: RuntimeWebSocketConnectionState,
): boolean {
  return connectionState === 'reconnecting'
    && (phase === 'active' || phase === 'reconnecting');
}
