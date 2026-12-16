import type { AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import {
  createNavigationApprovalRegistry,
  navigationUrlKey,
  type NavigationApproval,
  type NavigationApprovalRegistry,
  type NavigationIntent,
  type NavigationOperation,
} from './approval';

export interface NextRouterLike {
  push: (href: string, options?: { scroll?: boolean }) => void;
  replace: (href: string, options?: { scroll?: boolean }) => void;
  back: () => void;
  forward: () => void;
  refresh: () => void;
  prefetch: AppRouterInstance['prefetch'];
}

export interface AppNavigateOptions {
  scroll?: boolean;
  approval?: NavigationApproval;
}

export interface AppRouter {
  push: (href: string, options?: AppNavigateOptions) => boolean;
  replace: (href: string, options?: AppNavigateOptions) => boolean;
  back: () => void;
  forward: () => void;
  refresh: () => void;
  prefetch: NextRouterLike['prefetch'];
  confirm: (intent: NavigationIntent) => NavigationApproval | null;
}

export interface WorkspaceRouterDependencies {
  nextRouter: NextRouterLike;
  confirmNavigation: () => boolean;
  approvals?: NavigationApprovalRegistry;
  currentUrl?: () => string;
}

/** Application-owned navigation boundary; no Next debug globals are patched. */
export function createWorkspaceRouter({
  nextRouter,
  confirmNavigation,
  approvals = createNavigationApprovalRegistry(),
  currentUrl = () => window.location.href,
}: WorkspaceRouterDependencies): AppRouter {
  const navigate = (
    operation: NavigationOperation,
    href: string,
    options?: AppNavigateOptions,
  ): boolean => {
    const current = currentUrl();
    const target = new URL(href, current).href;
    const approved = options?.approval
      ? approvals.consume(options.approval, target, operation, current)
      : false;
    const changed = navigationUrlKey(target, current) !== navigationUrlKey(current, current);
    if (!approved && changed && !confirmNavigation()) return false;
    const nextOptions = { ...options };
    if ('approval' in nextOptions) delete nextOptions.approval;
    nextRouter[operation](href, nextOptions);
    return true;
  };

  return {
    push: (href, options) => navigate('push', href, options),
    replace: (href, options) => navigate('replace', href, options),
    back: () => nextRouter.back(),
    forward: () => nextRouter.forward(),
    refresh: () => nextRouter.refresh(),
    prefetch: (href, options) => nextRouter.prefetch(href, options),
    confirm: (intent) => confirmNavigation() ? approvals.issue(intent, currentUrl()) : null,
  };
}
