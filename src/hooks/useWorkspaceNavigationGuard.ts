'use client';

import { useEffect } from 'react';
import { installWorkspaceNavigationGuard } from '@/lib/workspace-navigation/history-guard';

export { installWorkspaceNavigationGuard } from '@/lib/workspace-navigation/history-guard';

export function useWorkspaceNavigationGuard(confirmNavigation: () => boolean): void {
  useEffect(() => {
    let uninstall = () => {};
    // Next.js installs its own history wrappers in an effect. Install after that
    // effect flush; route-intent confirmation lives in the application router facade.
    const timer = setTimeout(() => {
      uninstall = installWorkspaceNavigationGuard(confirmNavigation);
    }, 0);
    return () => {
      clearTimeout(timer);
      uninstall();
    };
  }, [confirmNavigation]);
}
