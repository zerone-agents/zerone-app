'use client';

import { useEffect } from 'react';

const HISTORY_INDEX_KEY = '__zeroneWorkspaceHistoryIndex';

type HistoryState = Record<string, unknown>;

interface NavigationDestinationLike {
  index: number;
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

/** Guard both Next.js history mutations and browser Back/Forward before route commit. */
export function installWorkspaceNavigationGuard(confirmNavigation: () => boolean): () => void {
  const history = window.history;
  const location = window.location;
  const navigation = getNavigation();
  const originalPushState = history.pushState.bind(history);
  const originalReplaceState = history.replaceState.bind(history);
  let currentIndex = 0;
  let currentUrl = location.href;
  let currentNavigationIndex = navigation?.currentEntry?.index ?? 0;

  originalReplaceState(stampState(history.state, currentIndex), '', currentUrl);

  const pushState: History['pushState'] = (data, _unused, url) => {
    const nextUrl = resolveUrl(url, currentUrl);
    if (nextUrl !== currentUrl && !confirmNavigation()) return;
    const nextIndex = currentIndex + 1;
    originalPushState(stampState(data, nextIndex), _unused, url);
    currentIndex = nextIndex;
    currentUrl = nextUrl;
    currentNavigationIndex = navigation?.currentEntry?.index ?? currentNavigationIndex + 1;
  };

  const replaceState: History['replaceState'] = (data, _unused, url) => {
    const nextUrl = resolveUrl(url, currentUrl);
    if (nextUrl !== currentUrl && !confirmNavigation()) return;
    originalReplaceState(stampState(data, currentIndex), _unused, url);
    currentUrl = nextUrl;
    currentNavigationIndex = navigation?.currentEntry?.index ?? currentNavigationIndex;
  };

  const handleNavigate = (event: NavigateEventLike) => {
    if (event.navigationType !== 'traverse' || !event.canIntercept) return;
    if (confirmNavigation()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const handlePopState = (event: PopStateEvent) => {
    const targetIndex = stateIndex(event.state);
    const targetNavigationIndex = navigation?.currentEntry?.index;
    const targetUrl = location.href;
    const moved = targetIndex !== currentIndex || targetUrl !== currentUrl;
    if (moved && !confirmNavigation()) {
      event.stopImmediatePropagation();
      const delta = targetNavigationIndex !== undefined
        ? currentNavigationIndex - targetNavigationIndex
        : targetIndex !== undefined
          ? currentIndex - targetIndex
          : 1;
      if (delta !== 0) history.go(delta);
      return;
    }
    if (targetIndex !== undefined) currentIndex = targetIndex;
    currentUrl = targetUrl;
    currentNavigationIndex = targetNavigationIndex ?? currentNavigationIndex;
  };

  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (confirmNavigation()) return;
    event.preventDefault();
    event.returnValue = '';
  };

  const handleClick = (event: MouseEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest('a[href]');
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const nextUrl = new URL(anchor.href, location.href);
    if (nextUrl.origin !== location.origin || nextUrl.href === currentUrl) return;
    if (anchor.target === '_blank' || anchor.hasAttribute('download')) return;
    if (confirmNavigation()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  history.pushState = pushState;
  history.replaceState = replaceState;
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
  };
}

export function useWorkspaceNavigationGuard(confirmNavigation: () => boolean): void {
  useEffect(() => {
    let uninstall = () => {};
    // Next.js installs its own history wrappers in an effect. Install after that
    // effect flush so rejected navigations never reach the router first.
    const timer = setTimeout(() => {
      uninstall = installWorkspaceNavigationGuard(confirmNavigation);
    }, 0);
    return () => {
      clearTimeout(timer);
      uninstall();
    };
  }, [confirmNavigation]);
}
