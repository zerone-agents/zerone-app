import type { LastConversationConfig } from '@/types';

export type LastConversationConfigInput = Omit<LastConversationConfig, 'updatedAt' | 'effort'> & {
  effort?: string;
};

export interface LastConversationConfigState {
  loaded: boolean;
  config?: LastConversationConfig;
}

interface LastConversationConfigStoreDependencies {
  load: () => Promise<LastConversationConfig | undefined>;
  persist: (config: LastConversationConfigInput) => Promise<LastConversationConfig | undefined>;
}

export interface LastConversationConfigStore {
  getSnapshot: () => LastConversationConfigState;
  subscribe: (listener: () => void) => () => void;
  bootstrap: () => Promise<void>;
  update: (config: LastConversationConfigInput) => void;
  replace: (config: LastConversationConfigInput) => Promise<LastConversationConfig | undefined>;
}

export function createLastConversationConfigStore({
  load,
  persist,
}: LastConversationConfigStoreDependencies): LastConversationConfigStore {
  let state: LastConversationConfigState = { loaded: false };
  let bootstrapPromise: Promise<void> | undefined;
  let replacementVersion = 0;
  const listeners = new Set<() => void>();

  const publish = (nextState: LastConversationConfigState) => {
    state = nextState;
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    bootstrap: () => {
      if (state.loaded) return Promise.resolve();
      if (bootstrapPromise) return bootstrapPromise;

      const version = replacementVersion;
      bootstrapPromise = load()
        .then((config) => {
          if (version === replacementVersion) publish({ loaded: true, config });
        })
        .catch(() => {
          if (version === replacementVersion) publish({ loaded: true });
        })
        .finally(() => { bootstrapPromise = undefined; });
      return bootstrapPromise;
    },
    update: (config) => {
      replacementVersion += 1;
      publish({
        loaded: true,
        config: {
          ...config,
          effort: config.effort ?? '',
          updatedAt: state.config?.updatedAt ?? '',
        },
      });
    },
    replace: async (config) => {
      const version = ++replacementVersion;
      const optimisticConfig: LastConversationConfig = {
        ...config,
        effort: config.effort ?? '',
        updatedAt: state.config?.updatedAt ?? '',
      };
      publish({ loaded: true, config: optimisticConfig });

      const persisted = await persist(config);
      if (persisted && version === replacementVersion) {
        publish({ loaded: true, config: persisted });
      }
      return persisted;
    },
  };
}
