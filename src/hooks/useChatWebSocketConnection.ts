import { useSyncExternalStore } from 'react';

import {
  getChatWebSocketConnectionState,
  subscribeChatWebSocketConnection,
} from '@/lib/chat-websocket-client';

export function useChatWebSocketConnection() {
  return useSyncExternalStore(
    subscribeChatWebSocketConnection,
    getChatWebSocketConnectionState,
    getChatWebSocketConnectionState,
  );
}
