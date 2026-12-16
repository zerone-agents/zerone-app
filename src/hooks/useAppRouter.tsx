'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { createWorkspaceRouter, type AppRouter } from '@/lib/workspace-navigation/router-facade';

export const AppRouterContext = createContext<AppRouter | null>(null);

export interface AppRouterProviderProps {
  router: AppRouter;
  children?: ReactNode;
}

export function AppRouterProvider({ router, children }: AppRouterProviderProps) {
  return <AppRouterContext.Provider value={router}>{children}</AppRouterContext.Provider>;
}

export function useWorkspaceRouter(confirmNavigation: () => boolean): AppRouter {
  const nextRouter = useRouter();
  return useMemo(
    () => createWorkspaceRouter({ nextRouter, confirmNavigation }),
    [nextRouter, confirmNavigation],
  );
}

export function useAppRouter(): AppRouter {
  const router = useContext(AppRouterContext);
  if (!router) throw new Error('useAppRouter must be used within an AppRouterProvider');
  return router;
}
