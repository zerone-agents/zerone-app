'use client';

import { createContext, useContext, useState, useCallback, type ReactNode } from 'react';

interface ProviderContextValue {
  version: number;
  refresh: () => void;
}

const ProviderContext = createContext<ProviderContextValue>({ version: 0, refresh: () => {} });

export function ProviderProvider({ children }: { children: ReactNode }) {
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(v => v + 1), []);
  return (
    <ProviderContext.Provider value={{ version, refresh }}>
      {children}
    </ProviderContext.Provider>
  );
}

export function useProviderRefresh() {
  return useContext(ProviderContext).refresh;
}

export function useProviderVersion() {
  return useContext(ProviderContext).version;
}