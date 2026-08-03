import { useSyncExternalStore } from 'react';

import {
  getRuntimeWebSocketConnectionState,
  subscribeRuntimeWebSocketConnection,
} from '@/lib/runtime-websocket-client';

export function useRuntimeWebSocketConnection() {
  return useSyncExternalStore(
    subscribeRuntimeWebSocketConnection,
    getRuntimeWebSocketConnectionState,
    getRuntimeWebSocketConnectionState,
  );
}
