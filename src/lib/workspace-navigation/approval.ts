import {
  navigationSourceRouteKey,
  navigationUrlKey,
  normalizeNavigationPathname,
  resolveNavigationUrl,
} from '@/lib/navigation/url';

export { navigationUrlKey } from '@/lib/navigation/url';

export type NavigationOperation = 'push' | 'replace';

export interface NavigationIntent {
  operation: NavigationOperation;
  url?: string;
  pathPrefix?: string;
  isActive?: () => boolean;
}

export interface NavigationApproval {
  readonly id: symbol;
  readonly operation: NavigationOperation;
  readonly url: string | null;
  readonly pathPrefix: string | null;
  readonly sourceRoute: string;
  readonly isActive?: () => boolean;
  consumed: boolean;
}

export interface NavigationApprovalRegistry {
  issue: (intent: NavigationIntent, currentUrl: string) => NavigationApproval;
  consume: (
    approval: NavigationApproval,
    targetUrl: string,
    operation: NavigationOperation,
    currentUrl: string,
  ) => boolean;
}

function callerIsActive(approval: NavigationApproval): boolean {
  if (!approval.isActive) return true;
  try {
    return approval.isActive();
  } catch {
    return false;
  }
}

function sameDestination(left: string, right: string, currentUrl: string): boolean {
  return navigationUrlKey(left, currentUrl) === navigationUrlKey(right, currentUrl);
}

function matchesIntent(
  approval: NavigationApproval,
  targetUrl: string,
  operation: NavigationOperation,
  currentUrl: string,
): boolean {
  if (approval.consumed || approval.operation !== operation) return false;
  if (approval.url) return sameDestination(approval.url, targetUrl, currentUrl);
  if (!approval.pathPrefix) return false;
  const target = new URL(resolveNavigationUrl(targetUrl, currentUrl));
  const prefix = new URL(resolveNavigationUrl(approval.pathPrefix, currentUrl));
  if (target.origin !== prefix.origin) return false;
  const normalizedPrefix = normalizeNavigationPathname(prefix.pathname);
  if (normalizedPrefix === '/') return true;
  return normalizeNavigationPathname(target.pathname).startsWith(`${normalizedPrefix}/`);
}

/** One-shot, caller-owned approvals that survive async work and match route intent. */
export function createNavigationApprovalRegistry(): NavigationApprovalRegistry {
  const approvals = new WeakSet<NavigationApproval>();
  return {
    issue(intent, currentUrl) {
      if (!intent.url && !intent.pathPrefix) throw new Error('Navigation intent requires a URL or path prefix');
      const approval: NavigationApproval = {
        id: Symbol('workspace-navigation-approval'),
        operation: intent.operation,
        url: intent.url ? resolveNavigationUrl(intent.url, currentUrl) : null,
        pathPrefix: intent.pathPrefix ? resolveNavigationUrl(intent.pathPrefix, currentUrl) : null,
        sourceRoute: navigationSourceRouteKey(currentUrl, currentUrl),
        isActive: intent.isActive,
        consumed: false,
      };
      approvals.add(approval);
      return approval;
    },
    consume(approval, targetUrl, operation, currentUrl) {
      if (!approvals.has(approval) || approval.consumed) return false;
      if (approval.sourceRoute !== navigationSourceRouteKey(currentUrl, currentUrl) || !callerIsActive(approval)) {
        approval.consumed = true;
        return false;
      }
      if (!matchesIntent(approval, targetUrl, operation, currentUrl)) return false;
      approval.consumed = true;
      return true;
    },
  };
}
