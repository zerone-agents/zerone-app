export const HISTORY_INDEX_KEY = '__zeroneWorkspaceHistoryIndex';
export const HISTORY_GENERATION_KEY = '__zeroneWorkspaceHistoryGeneration';

type HistoryState = Record<string, unknown>;

interface HistoryStamp {
  generation: number;
  index: number;
}

export interface NavigationDestinationLike {
  index: number;
  url?: string;
}

export interface NavigateEventLike extends Event {
  navigationType: string;
  canIntercept: boolean;
  destination: NavigationDestinationLike;
}

export interface NavigationLike {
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

export interface TraversalTrackerOptions {
  history: History;
  location: Location;
  navigation?: NavigationLike;
  confirmNavigation: () => boolean;
  originalReplaceState: History['replaceState'];
}

export interface TraversalTracker {
  currentUrl: () => string;
  currentState: () => unknown;
  currentGeneration: () => number;
  currentIndex: () => number;
  nextIndex: () => number;
  recordPush: (url: string, state: unknown) => void;
  recordReplace: (url: string, state: unknown) => void;
  expectDelta: (delta: number | undefined) => void;
  handleNavigate: (event: NavigateEventLike) => void;
  handlePopState: (event: PopStateEvent) => void;
  dispose: () => void;
}

export function stampHistoryState(data: unknown, index: number, generation: number): HistoryState {
  const state = typeof data === 'object' && data !== null && !Array.isArray(data)
    ? data as HistoryState
    : {};
  return { ...state, [HISTORY_INDEX_KEY]: index, [HISTORY_GENERATION_KEY]: generation };
}

function stateStamp(data: unknown): HistoryStamp | undefined {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
  const state = data as HistoryState;
  const generation = state[HISTORY_GENERATION_KEY];
  const index = state[HISTORY_INDEX_KEY];
  if (typeof generation !== 'number' || !Number.isInteger(generation) || generation < 0) return undefined;
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) return undefined;
  return { generation, index };
}

function resolveUrl(url: string | URL | null | undefined, current: string): string {
  return new URL(url ?? current, current).href;
}

/**
 * Tracks same-document traversal. Reversal is attempted only when the History
 * API exposes a reliable index/direction; otherwise traversal is allowed rather
 * than rewriting and destroying the destination entry.
 */
export function createTraversalTracker({
  history,
  location,
  navigation,
  confirmNavigation,
  originalReplaceState,
}: TraversalTrackerOptions): TraversalTracker {
  const initialStamp = stateStamp(history.state);
  let currentGeneration = initialStamp?.generation ?? 0;
  let currentIndex = initialStamp?.index ?? 0;
  let currentUrl = location.href;
  let currentState: unknown = stampHistoryState(history.state, currentIndex, currentGeneration);
  let currentNavigationIndex = navigation?.currentEntry?.index ?? 0;
  let expectedHistoryDelta: number | undefined;
  let approvedTraversalIndex: number | undefined;
  let approvedTraversalUrl: string | undefined;

  originalReplaceState(currentState, '', currentUrl);
  currentState = history.state;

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
    const targetStamp = stateStamp(event.state);
    const targetIndex = targetStamp?.generation === currentGeneration ? targetStamp.index : undefined;
    const targetNavigationIndex = navigation?.currentEntry?.index;
    const targetUrl = location.href;
    const traversalApproved = (targetNavigationIndex !== undefined && targetNavigationIndex === approvedTraversalIndex)
      || (approvedTraversalUrl !== undefined && approvedTraversalUrl === targetUrl);
    if (traversalApproved) {
      approvedTraversalIndex = undefined;
      approvedTraversalUrl = undefined;
    }
    const moved = targetIndex !== currentIndex || targetUrl !== currentUrl;
    if (moved && !traversalApproved) {
      const delta = targetNavigationIndex !== undefined
        ? currentNavigationIndex - targetNavigationIndex
        : targetIndex !== undefined
          ? currentIndex - targetIndex
          : requestedDelta !== undefined
            ? -requestedDelta
            : undefined;
      if (delta !== undefined && delta !== 0) {
        if (!confirmNavigation()) {
          event.stopImmediatePropagation();
          history.go(delta);
          return;
        }
      }
      // No reliable direction/index: allow the traversal. Rewriting the target
      // with replaceState would destroy the user's history entry.
    }
    if (targetStamp) {
      currentGeneration = targetStamp.generation;
      currentIndex = targetStamp.index;
    } else {
      currentGeneration += 1;
      currentIndex = 0;
    }
    currentUrl = targetUrl;
    currentState = event.state;
    currentNavigationIndex = targetNavigationIndex ?? currentNavigationIndex;
  };

  return {
    currentUrl: () => currentUrl,
    currentState: () => currentState,
    currentGeneration: () => currentGeneration,
    currentIndex: () => currentIndex,
    nextIndex: () => currentIndex + 1,
    recordPush(url, state) {
      expectedHistoryDelta = undefined;
      currentIndex += 1;
      currentUrl = url;
      currentState = state;
      currentNavigationIndex = navigation?.currentEntry?.index ?? currentNavigationIndex + 1;
    },
    recordReplace(url, state) {
      expectedHistoryDelta = undefined;
      currentUrl = url;
      currentState = state;
      currentNavigationIndex = navigation?.currentEntry?.index ?? currentNavigationIndex;
    },
    expectDelta(delta) {
      expectedHistoryDelta = delta;
    },
    handleNavigate,
    handlePopState,
    dispose() {
      navigation?.removeEventListener('navigate', handleNavigate, true);
      approvedTraversalIndex = undefined;
      approvedTraversalUrl = undefined;
      expectedHistoryDelta = undefined;
    },
  };
}

export { resolveUrl };
