import {
  createTraversalTracker,
  resolveUrl,
  stampHistoryState,
  type NavigationLike,
} from './traversal-tracker';

const GUARD_KEY = Symbol.for('zerone.workspaceNavigationGuard');

type GuardHost = Window & {
  [GUARD_KEY]?: { dispose: () => void };
};

type HistoryMethod = 'pushState' | 'replaceState' | 'back' | 'forward' | 'go';

function getNavigation(): NavigationLike | undefined {
  return (window as unknown as { navigation?: NavigationLike }).navigation;
}

function restoreMethod(
  history: History,
  method: HistoryMethod,
  wrapper: History[HistoryMethod],
  descriptor: PropertyDescriptor | undefined,
): void {
  const current = Object.getOwnPropertyDescriptor(history, method);
  if (current?.value !== wrapper) return;
  if (descriptor) Object.defineProperty(history, method, descriptor);
  else Reflect.deleteProperty(history, method);
}

/** Install history/traversal bookkeeping without patching Next debug globals. */
export function installWorkspaceNavigationGuard(confirmNavigation: () => boolean): () => void {
  const host = window as GuardHost;
  host[GUARD_KEY]?.dispose();

  const history = window.history;
  const location = window.location;
  const navigation = getNavigation();
  const methods: HistoryMethod[] = ['pushState', 'replaceState', 'back', 'forward', 'go'];
  const descriptors = new Map(methods.map(method => [method, Object.getOwnPropertyDescriptor(history, method)]));
  const originalPushState = history.pushState.bind(history);
  const originalReplaceState = history.replaceState.bind(history);
  const originalBack = history.back.bind(history);
  const originalForward = history.forward.bind(history);
  const originalGo = history.go.bind(history);
  const tracker = createTraversalTracker({
    history,
    location,
    navigation,
    confirmNavigation,
    originalReplaceState,
  });

  const pushState: History['pushState'] = (data, unused, url) => {
    const nextUrl = resolveUrl(url, tracker.currentUrl());
    const nextState = stampHistoryState(data, tracker.nextIndex(), tracker.currentGeneration());
    originalPushState(nextState, unused, url);
    tracker.recordPush(nextUrl, history.state);
  };

  const replaceState: History['replaceState'] = (data, unused, url) => {
    const nextUrl = resolveUrl(url, tracker.currentUrl());
    const nextState = stampHistoryState(data, tracker.currentIndex(), tracker.currentGeneration());
    originalReplaceState(nextState, unused, url);
    tracker.recordReplace(nextUrl, history.state);
  };

  const back: History['back'] = () => {
    tracker.expectDelta(-1);
    originalBack();
  };
  const forward: History['forward'] = () => {
    tracker.expectDelta(1);
    originalForward();
  };
  const go: History['go'] = (delta) => {
    tracker.expectDelta(delta === 0 ? undefined : delta);
    originalGo(delta);
  };

  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    if (confirmNavigation()) return;
    event.preventDefault();
    event.returnValue = '';
  };

  history.pushState = pushState;
  history.replaceState = replaceState;
  history.back = back;
  history.forward = forward;
  history.go = go;
  navigation?.addEventListener('navigate', tracker.handleNavigate, true);
  window.addEventListener('popstate', tracker.handlePopState, true);
  window.addEventListener('beforeunload', handleBeforeUnload);

  const installation = {
    dispose() {
      navigation?.removeEventListener('navigate', tracker.handleNavigate, true);
      window.removeEventListener('popstate', tracker.handlePopState, true);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      restoreMethod(history, 'pushState', pushState, descriptors.get('pushState'));
      restoreMethod(history, 'replaceState', replaceState, descriptors.get('replaceState'));
      restoreMethod(history, 'back', back, descriptors.get('back'));
      restoreMethod(history, 'forward', forward, descriptors.get('forward'));
      restoreMethod(history, 'go', go, descriptors.get('go'));
      tracker.dispose();
      if (host[GUARD_KEY] === installation) delete host[GUARD_KEY];
    },
  };
  host[GUARD_KEY] = installation;
  return installation.dispose;
}
