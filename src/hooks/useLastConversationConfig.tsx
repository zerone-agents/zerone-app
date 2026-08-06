'use client';

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import {
  loadLastConversationConfig,
  persistLastConversationConfig,
} from '@/lib/last-conversation-config-client';
import {
  createLastConversationConfigStore,
  type LastConversationConfigInput,
  type LastConversationConfigState,
  type LastConversationConfigStore,
} from '@/lib/last-conversation-config-store';

const serverSnapshot: LastConversationConfigState = { loaded: false };
const sharedStore = createLastConversationConfigStore({
  load: loadLastConversationConfig,
  persist: persistLastConversationConfig,
});

interface LastConversationConfigContextValue extends LastConversationConfigState {
  update: LastConversationConfigStore['update'];
  replace: LastConversationConfigStore['replace'];
}

const LastConversationConfigContext = createContext<LastConversationConfigContextValue | null>(null);

export function LastConversationConfigProvider({ children }: { children: ReactNode }) {
  const snapshot = useSyncExternalStore(
    sharedStore.subscribe,
    sharedStore.getSnapshot,
    () => serverSnapshot,
  );

  useEffect(() => {
    void sharedStore.bootstrap();
  }, []);

  const value = useMemo(() => ({
    ...snapshot,
    update: sharedStore.update,
    replace: sharedStore.replace,
  }), [snapshot]);

  return (
    <LastConversationConfigContext.Provider value={value}>
      {children}
    </LastConversationConfigContext.Provider>
  );
}

export function useLastConversationConfig(): LastConversationConfigContextValue {
  const context = useContext(LastConversationConfigContext);
  if (!context) {
    throw new Error('useLastConversationConfig must be used within LastConversationConfigProvider');
  }
  return context;
}

export type { LastConversationConfigInput };
