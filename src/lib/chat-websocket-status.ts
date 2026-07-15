import type { SessionStreamSnapshot } from '@/types';

import type { ChatWebSocketConnectionState } from './chat-websocket-client';

export function shouldShowWebSocketReconnecting(
  phase: SessionStreamSnapshot['phase'] | undefined,
  connectionState: ChatWebSocketConnectionState,
): boolean {
  return connectionState === 'reconnecting'
    && (phase === 'active' || phase === 'reconnecting');
}
