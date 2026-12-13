'use client';

import { useEffect } from 'react';

const HISTORY_INDEX_KEY = '__zeroneWorkspaceHistoryIndex';

type HistoryState = Record<string, unknown>;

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

/** Guard both Next.js history mutations and browser Back/Forward before route commit. */
export function installWorkspaceNavigationGuard(confirmNavigation: () => boolean): () => void {
  const history = window.history;
  const location = window.location;
  const originalPushState = history.pushState.bind(history);
  const originalReplaceState = history.replaceState.bind(history);
  let currentIndex = 0;

  originalReplaceState(stampState(history.state, currentIndex), '', location.href);

  const pushState: History['pushState'] = (data, _unused, url) => {
    const nextUrl = resolveUrl(url, location.href);
    if (nextUrl !== location.href && !confirmNavigation()) {
      throw new DOMException('Workspace navigation cancelled', 'AbortError');
    }
    const nextIndex = currentIndex + 1;
    originalPushState(stampState(data, nextIndex), _unused, url);
    currentIndex = nextIndex;
  };

  const replaceState: History['replaceState'] = (data, _unused, url) => {
    const nextUrl = resolveUrl(url, location.href);
    if (nextUrl !== location.href && !confirmNavigation()) {
      throw new DOMException('Workspace navigation cancelled', 'AbortError');
    }
    originalReplaceState(stampState(data, currentIndex), _unused, url);
  };

  const handlePopState = (event: PopStateEvent) => {
    const targetIndex = stateIndex(event.state);
    if (targetIndex !== undefined && targetIndex !== currentIndex && !confirmNavigation()) {
      event.stopImmediatePropagation();
      history.go(currentIndex - targetIndex);
      return;
    }
    if (targetIndex !== undefined) currentIndex = targetIndex;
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
    if (nextUrl.origin !== location.origin || nextUrl.href === location.href) return;
    if (anchor.target === '_blank' || anchor.hasAttribute('download')) return;
    if (confirmNavigation()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  history.pushState = pushState;
  history.replaceState = replaceState;
  window.addEventListener('popstate', handlePopState, true);
  window.addEventListener('beforeunload', handleBeforeUnload);
  window.addEventListener('click', handleClick, true);

  return () => {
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
