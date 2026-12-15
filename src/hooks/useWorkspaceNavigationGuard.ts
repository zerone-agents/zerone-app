'use client';

import { useEffect } from 'react';

const HISTORY_INDEX_KEY = '__zeroneWorkspaceHistoryIndex';

type HistoryState = Record<string, unknown>;

interface NavigationDestinationLike {
  index: number;
  url?: string;
}

interface NavigateEventLike extends Event {
  navigationType: string;
  canIntercept: boolean;
  destination: NavigationDestinationLike;
}

interface NavigationLike {
  currentEntry: NavigationDestinationLike | null;
  addEventListener: (
    type: 'navigate',
    listener: (event: NavigateEventLike) => void,
    options?: AddEventListenerOptions | boolean,
  ) => void;
  removeEventListener: (
    type: 'navigate',
    listener: (event: NavigateEventLike) => void,
    options?: AddEventListenerOptions | boolean,
  ) => void;
}

interface NextRouterLike {
  push: (href: string, options?: unknown) => void;
  replace: (href: string, options?: unknown) => void;
}

interface NextLike {
  router?: NextRouterLike;
}

let activeConfirmNavigation: (() => boolean) | null = null;
let navigationPreapproved = false;
let approvedNavigationUrl: string | null = null;
let approvedTraversalIndex: number | undefined;
let approvedTraversalUrl: string | undefined;
let restoreNextRouter: (() => void) | null = null;
let routerAccessorTarget: NextLike | null = null;

function stampState(data: unknown, index: number): HistoryState {
  const state = typeof data === 'object' && data !== null && !Array.isArray(data)
    ? data as HistoryState
    : {};
  return { ...state, [HISTORY_INDEX_KEY]: index };
}

function stateIndex(data: unknown): number | undefined {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
  const value = (data as HistoryState)[HISTORY_INDEX_KEY];
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function resolveUrl(url: string | URL | null | undefined, current: string): string {
  return new URL(url ?? current, current).href;
}

function getNavigation(): NavigationLike | undefined {
  return (window as unknown as { navigation?: NavigationLike }).navigation;
}

function getNext(): NextLike | undefined {
  return (window as unknown as { next?: NextLike }).next;
}

function wrapNextRouter(router: NextRouterLike): void {
  if (restoreNextRouter) return;
  const originalPush = router.push;
  const originalReplace = router.replace;
  const guardedPush: NextRouterLike['push'] = function push(this: NextRouterLike, href, options) {
    const nextUrl = resolveUrl(href, window.location.href);
    approvedNavigationUrl = null;
    if (navigationPreapproved) {
      navigationPreapproved = false;
    } else if (nextUrl !== window.location.href && activeConfirmNavigation && !activeConfirmNavigation()) {
      return;
    }
    approvedNavigationUrl = nextUrl;
    return originalPush.call(this, href, options);
  };
  const guardedReplace: NextRouterLike['replace'] = function replace(this: NextRouterLike, href, options) {
    const nextUrl = resolveUrl(href, window.location.href);
    approvedNavigationUrl = null;
    if (navigationPreapproved) {
      navigationPreapproved = false;
    } else if (nextUrl !== window.location.href && activeConfirmNavigation && !activeConfirmNavigation()) {
      return;
    }
    approvedNavigationUrl = nextUrl;
    return originalReplace.call(this, href, options);
  };
  router.push = guardedPush;
  router.replace = guardedReplace;
  restoreNextRouter = () => {
    if (router.push === guardedPush) router.push = originalPush;
    if (router.replace === guardedReplace) router.replace = originalReplace;
    restoreNextRouter = null;
  };
}

/** Install before child components call useRouter() and memoize its methods. */
function ensureNextRouterGuard(): void {
  if (typeof window === 'undefined') return;
  const next = getNext();
  if (!next) return;
  if (next.router) {
    wrapNextRouter(next.router);
    return;
  }
  if (routerAccessorTarget === next) return;
  const descriptor = Object.getOwnPropertyDescriptor(next, 'router');
  if (descriptor && (!descriptor.configurable || descriptor.get || descriptor.set)) return;
  let router: NextRouterLike | undefined = next.router;
  Object.defineProperty(next, 'router', {
    configurable: true,
    enumerable: true,
    get: () => router,
    set: (value: NextRouterLike | undefined) => {
      router = value;
      if (value) wrapNextRouter(value);
    },
  });
  routerAccessorTarget = next;
}

function consumeNavigationApproval(nextUrl: string): boolean {
  if (approvedNavigationUrl !== nextUrl) return false;
  approvedNavigationUrl = null;
  return true;
}

/** Mark a caller-confirmed router push/replace as approved for the next microtask. */
export function approveNextWorkspaceNavigation(): void {
  navigationPreapproved = true;
  queueMicrotask(() => { navigationPreapproved = false; });
}

/** Guard Next Router commits, history mutations, and browser Back/Forward. */
export function installWorkspaceNavigationGuard(confirmNavigation: () => boolean): () => void {
  activeConfirmNavigation = confirmNavigation;
  ensureNextRouterGuard();

  const history = window.history;
  const location = window.location;
  const navigation = getNavigation();
  const originalPushState = history.pushState.bind(history);
  const originalReplaceState = history.replaceState.bind(history);
  const originalBack = history.back.bind(history);
  const originalForward = history.forward.bind(history);
  const originalGo = history.go.bind(history);
  let currentIndex = 0;
  let currentUrl = location.href;
  let currentState = stampState(history.state, currentIndex);
  let currentNavigationIndex = navigation?.currentEntry?.index ?? 0;
  let expectedHistoryDelta: number | undefined;

  originalReplaceState(currentState, '', currentUrl);
  currentState = history.state;

  const pushState: History['pushState'] = (data, _unused, url) => {
    const nextUrl = resolveUrl(url, currentUrl);
    const approved = consumeNavigationApproval(nextUrl);
    if (nextUrl !== currentUrl && !approved && !confirmNavigation()) return;
    const nextIndex = currentIndex + 1;
    originalPushState(stampState(data, nextIndex), _unused, url);
    currentIndex = nextIndex;
    currentUrl = nextUrl;
    currentState = history.state;
    currentNavigationIndex = navigation?.currentEntry?.index ?? currentNavigationIndex + 1;
  };

  const replaceState: History['replaceState'] = (data, _unused, url) => {
    const nextUrl = resolveUrl(url, currentUrl);
    const approved = consumeNavigationApproval(nextUrl);
    if (nextUrl !== currentUrl && !approved && !confirmNavigation()) return;
    originalReplaceState(stampState(data, currentIndex), _unused, url);
    currentUrl = nextUrl;
    currentState = history.state;
    currentNavigationIndex = navigation?.currentEntry?.index ?? currentNavigationIndex;
  };

  const handleNavigate = (event: NavigateEventLike) => {
    if (event.navigationType !== 'traverse' || !event.canIntercept) return;
    approvedTraversalIndex = undefined;
    approvedTraversalUrl = undefined;
    if (confirmNavigation()) {
      approvedTraversalIndex = event.destination.index;
      approvedTraversalUrl = event.destination.url;
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const handlePopState = (event: PopStateEvent) => {
    const requestedDelta = expectedHistoryDelta;
    expectedHistoryDelta = undefined;
    const targetIndex = stateIndex(event.state);
    const targetNavigationIndex = navigation?.currentEntry?.index;
    const targetUrl = location.href;
    const traversalApproved = (targetNavigationIndex !== undefined && targetNavigationIndex === approvedTraversalIndex)
      || (approvedTraversalUrl !== undefined && approvedTraversalUrl === targetUrl);
    if (traversalApproved) {
      approvedTraversalIndex = undefined;
      approvedTraversalUrl = undefined;
    }
    const moved = targetIndex !== currentIndex || targetUrl !== currentUrl;
    if (moved && !traversalApproved && !confirmNavigation()) {
      event.stopImmediatePropagation();
      const delta = targetNavigationIndex !== undefined
        ? currentNavigationIndex - targetNavigationIndex
        : targetIndex !== undefined
          ? currentIndex - targetIndex
          : requestedDelta !== undefined
            ? -requestedDelta
            : undefined;
      if (delta !== undefined) {
        if (delta !== 0) history.go(delta);
      } else {
        // The History API exposes no traversal direction. Never guess Forward:
        // restore the known entry in place when no direction hint is available.
        originalReplaceState(currentState, '', currentUrl);
      }
      return;
    }
    if (targetIndex !== undefined) currentIndex = targetIndex;
    currentUrl = targetUrl;
    currentState = event.state;
    currentNavigationIndex = targetNavigationIndex ?? currentNavigationIndex;
  };

  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (approvedNavigationUrl !== null) {
      approvedNavigationUrl = null;
      return;
    }
    if (confirmNavigation()) return;
    event.preventDefault();
    event.returnValue = '';
  };

  const handleClick = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest('a[href]');
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const nextUrl = new URL(anchor.href, location.href);
    if (nextUrl.origin !== location.origin || nextUrl.href === currentUrl) return;
    if (anchor.target === '_blank' || anchor.hasAttribute('download')) return;
    approvedNavigationUrl = null;
    if (confirmNavigation()) {
      approvedNavigationUrl = nextUrl.href;
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const back: History['back'] = () => {
    expectedHistoryDelta = -1;
    originalBack();
  };
  const forward: History['forward'] = () => {
    expectedHistoryDelta = 1;
    originalForward();
  };
  const go: History['go'] = (delta) => {
    if (delta !== 0) expectedHistoryDelta = delta;
    originalGo(delta);
  };

  history.pushState = pushState;
  history.replaceState = replaceState;
  history.back = back;
  history.forward = forward;
  history.go = go;
  navigation?.addEventListener('navigate', handleNavigate, true);
  window.addEventListener('popstate', handlePopState, true);
  window.addEventListener('beforeunload', handleBeforeUnload);
  window.addEventListener('click', handleClick, true);

  return () => {
    navigation?.removeEventListener('navigate', handleNavigate, true);
    window.removeEventListener('popstate', handlePopState, true);
    window.removeEventListener('beforeunload', handleBeforeUnload);
    window.removeEventListener('click', handleClick, true);
    if (history.pushState === pushState) history.pushState = originalPushState;
    if (history.replaceState === replaceState) history.replaceState = originalReplaceState;
    if (history.back === back) history.back = originalBack;
    if (history.forward === forward) history.forward = originalForward;
    if (history.go === go) history.go = originalGo;
    if (activeConfirmNavigation === confirmNavigation) activeConfirmNavigation = null;
    navigationPreapproved = false;
    approvedNavigationUrl = null;
    approvedTraversalIndex = undefined;
    approvedTraversalUrl = undefined;
    restoreNextRouter?.();
  };
}

// App Router assigns window.next.router before rendering AppShell. Install at
// module evaluation so useRouter() memoizes guarded push/replace methods.
if (typeof window !== 'undefined') ensureNextRouterGuard();

export function useWorkspaceNavigationGuard(confirmNavigation: () => boolean): void {
  useEffect(() => {
    let uninstall = () => {};
    // Next.js installs its own history wrappers in an effect. Install after that
    // effect flush; router methods were already guarded at module evaluation.
    const timer = setTimeout(() => {
      uninstall = installWorkspaceNavigationGuard(confirmNavigation);
    }, 0);
    return () => {
      clearTimeout(timer);
      uninstall();
    };
  }, [confirmNavigation]);
}
