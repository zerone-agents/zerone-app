import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { NavRail } from '../../components/layout/NavRail';
import { TooltipProvider } from '../../components/ui/tooltip';
import { AppRouterContext } from '../../hooks/useAppRouter';
import { PanelContext, StreamingContext, type PanelContextValue } from '../../hooks/usePanel';
import { LastConversationConfigProvider } from '../../hooks/useLastConversationConfig';
import {
  AUTO_APPROVE_CHANGED_EVENT,
  AUTO_APPROVE_SETTING_KEY,
  getAutoApproveWarning,
  getAutoApproveWarningState,
  refreshAutoApproveWarning,
  resetAutoApproveWarningForTest,
  setAutoApproveWarningSnapshot,
  useAutoApproveWarning,
} from '../../hooks/useAutoApproveWarning';
import en from '../../i18n/en';
import zh from '../../i18n/zh';
import type { AppRouter } from '../../lib/workspace-navigation/router-facade';

const originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalRaf = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
const originalCancelRaf = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame');
const originalFetch = globalThis.fetch;
const roots: ReactTestRenderer[] = [];
const noop = () => {};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createPanelContext(): PanelContextValue {
  return {
    chatListOpen: true,
    setChatListOpen: noop,
    workingDirectory: '/repo',
    setWorkingDirectory: noop,
    workspaceDirectory: '/workspaces/s1',
    setWorkspaceDirectory: noop,
    sessionId: '',
    setSessionId: noop,
    sessionTitle: '',
    setSessionTitle: noop,
    streamingSessionId: '',
    setStreamingSessionId: noop,
    pendingApprovalSessionId: '',
    setPendingApprovalSessionId: noop,
    isUserBound: true,
    setIsUserBound: noop,
    resolveBaseDir: () => undefined,
  } as unknown as PanelContextValue;
}

function createMockRouter(pushed: string[]): AppRouter {
  return {
    push: (href: string) => {
      pushed.push(href);
      return true;
    },
    replace: (href: string) => {
      pushed.push(href);
      return true;
    },
    back: noop,
    forward: noop,
    refresh: noop,
    prefetch: noop,
    navigate: () => true,
  } as unknown as AppRouter;
}

function mountNavRail(pushed: string[] = []) {
  const router = createMockRouter(pushed);
  let root!: ReactTestRenderer;
  const element = createElement(
    PathnameContext.Provider,
    { value: '/chat' },
    createElement(
      AppRouterContext.Provider,
      { value: router },
      createElement(
        PanelContext.Provider,
        { value: createPanelContext() },
        createElement(
          StreamingContext.Provider,
          {
            value: {
              activeStreamingSessions: new Set<string>(),
              pendingApprovalSessionIds: new Set<string>(),
              pendingQuestionSessionIds: new Set<string>(),
              completedSessions: new Set<string>(),
              markSessionRead: noop,
            },
          },
          createElement(
            LastConversationConfigProvider,
            null,
            createElement(
              TooltipProvider,
              null,
              createElement(NavRail, { open: true, width: 240 }),
            ),
          ),
        ),
      ),
    ),
  );
  return {
    async mount() {
      await act(async () => {
        root = create(element);
      });
      roots.push(root);
      return root;
    },
  };
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  const documentTarget = Object.assign(new EventTarget(), {
    documentElement: { scrollLeft: 0, scrollTop: 0 },
    body: { scrollLeft: 0, scrollTop: 0 },
    head: { appendChild: noop },
    createElement: () => ({ animate: noop, style: {} }),
  });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: documentTarget });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      location: { href: 'http://localhost/chat', origin: 'http://localhost' },
      document: documentTarget,
      innerWidth: 1024,
      innerHeight: 768,
      pageYOffset: 0,
      scrollTo: noop,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 0; },
      cancelAnimationFrame: noop,
      getComputedStyle: () => ({ position: 'static', getPropertyValue: () => '' }),
      matchMedia: () => ({ matches: true, addEventListener: noop, removeEventListener: noop }),
    }),
  });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (cb: FrameRequestCallback) => { cb(0); return 0; },
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: noop,
  });
  resetAutoApproveWarningForTest({ enabled: false, loaded: false });
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount();
    });
  }
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (cb: FrameRequestCallback) => { cb(0); return 0; },
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: noop,
  });
  resetAutoApproveWarningForTest({ enabled: false, loaded: false });
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
  if (originalCancelRaf) Object.defineProperty(globalThis, 'cancelAnimationFrame', originalCancelRaf);
  else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
  if (originalRaf) Object.defineProperty(globalThis, 'requestAnimationFrame', originalRaf);
  else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  if (originalActEnvironment) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
  else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

test('i18n defines English and Chinese copy for global auto-approve warning', () => {
  assert.ok(en['settings.autoApproveGlobalWarning'].length > 0);
  assert.ok(en['settings.autoApproveGlobalWarningTooltip'].length > 0);
  assert.ok(zh['settings.autoApproveGlobalWarning'].length > 0);
  assert.ok(zh['settings.autoApproveGlobalWarningTooltip'].length > 0);
});

test('auto-approve warning hook loads initial state, syncs via event, and discards stale GETs', async () => {
  let remoteValue = 'true';
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/settings/app')) {
      return Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: remoteValue } });
    }
    return Response.json({});
  }) as typeof fetch;

  assert.equal(getAutoApproveWarning(), false);
  assert.equal(getAutoApproveWarningState().loaded, false);

  let seenA = false;
  let seenB = false;
  function ReaderA() {
    const enabled = useAutoApproveWarning();
    useEffect(() => { seenA = enabled; }, [enabled]);
    return null;
  }
  function ReaderB() {
    const enabled = useAutoApproveWarning();
    useEffect(() => { seenB = enabled; }, [enabled]);
    return null;
  }

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement('div', null, createElement(ReaderA), createElement(ReaderB)));
  });
  roots.push(root);

  assert.equal(seenA, true);
  assert.equal(seenB, true);
  assert.equal(getAutoApproveWarningState().loaded, true);

  // Event-driven refresh after remote change
  remoteValue = '';
  await act(async () => {
    window.dispatchEvent(new Event(AUTO_APPROVE_CHANGED_EVENT));
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(seenA, false);
  assert.equal(seenB, false);

  // Stale in-flight GET must not override a newer committed snapshot
  const pending = deferred<Response>();
  globalThis.fetch = (async () => pending.promise) as typeof fetch;
  const staleRefresh = refreshAutoApproveWarning();
  await act(async () => {
    setAutoApproveWarningSnapshot(true);
  });
  pending.resolve(Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: '' } }));
  await staleRefresh;
  assert.equal(getAutoApproveWarning(), true);
  assert.equal(seenA, true);
  assert.equal(seenB, true);
});

test('NavRail shows sidebar danger tint and warning icon immediately when auto-approve is enabled on initial load', async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/settings/app')) {
      return Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: 'true' } });
    }
    if (url.includes('/api/chat/sessions')) {
      return Response.json({ sessions: [] });
    }
    return Response.json({});
  }) as typeof fetch;

  const root = await mountNavRail().mount();
  const aside = root.root.findByType('aside');
  assert.equal(aside.props['data-auto-approve-warning'], 'true');
  assert.match(String(aside.props.className), /border-status-error-border/);

  const warningButtons = root.root
    .findAllByProps({ 'data-testid': 'auto-approve-warning-icon' })
    .filter((node) => node.type === 'button');
  assert.equal(warningButtons.length, 1);
  assert.equal(warningButtons[0].props['aria-label'], 'settings.autoApproveGlobalWarning');
});

test('NavRail toggles warning UI synchronously and navigates to /settings#general on icon click', async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/settings/app')) {
      return Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: '' } });
    }
    if (url.includes('/api/chat/sessions')) {
      return Response.json({ sessions: [] });
    }
    return Response.json({});
  }) as typeof fetch;

  const pushed: string[] = [];
  let sidebarClicked = 0;
  const onSidebarClicked = () => { sidebarClicked += 1; };
  window.addEventListener('sidebar-item-clicked', onSidebarClicked);

  try {
    const root = await mountNavRail(pushed).mount();

    // Initially off
    let aside = root.root.findByType('aside');
    assert.equal(aside.props['data-auto-approve-warning'], undefined);
    assert.equal(root.root.findAllByProps({ 'data-testid': 'auto-approve-warning-icon' }).length, 0);

    // Toggle on synchronously
    await act(async () => {
      setAutoApproveWarningSnapshot(true);
    });
    aside = root.root.findByType('aside');
    assert.equal(aside.props['data-auto-approve-warning'], 'true');
    const warningButtons = root.root
      .findAllByProps({ 'data-testid': 'auto-approve-warning-icon' })
      .filter((node) => node.type === 'button');
    assert.equal(warningButtons.length, 1);

    // Click warning icon navigates to /settings#general
    await act(async () => {
      warningButtons[0].props.onClick({
        defaultPrevented: false,
        preventDefault: noop,
        stopPropagation: noop,
      });
    });
    assert.deepEqual(pushed, ['/settings#general']);
    assert.equal(sidebarClicked, 1);

    // Toggle off synchronously
    await act(async () => {
      setAutoApproveWarningSnapshot(false);
    });
    aside = root.root.findByType('aside');
    assert.equal(aside.props['data-auto-approve-warning'], undefined);
    assert.equal(root.root.findAllByProps({ 'data-testid': 'auto-approve-warning-icon' }).length, 0);
  } finally {
    window.removeEventListener('sidebar-item-clicked', onSidebarClicked);
  }
});

test('globals.css defines opaque semantic sidebar warning variables and AppShell renders collapsed warning strip', () => {
  const globalsCss = fs.readFileSync(path.resolve(process.cwd(), 'src/app/globals.css'), 'utf8');
  assert.match(globalsCss, /\[data-auto-approve-warning="true"\]/);
  assert.match(globalsCss, /--sidebar:\s*color-mix\(in oklch,\s*var\(--status-error\)/);
  assert.match(globalsCss, /--sidebar-accent:\s*color-mix\(in oklch,\s*var\(--status-error\)/);
  assert.match(globalsCss, /--sidebar-border:\s*color-mix\(in oklch,\s*var\(--status-error\)/);

  const appShellSource = fs.readFileSync(path.resolve(process.cwd(), 'src/components/layout/AppShell.tsx'), 'utf8');
  assert.match(appShellSource, /useAutoApproveWarning/);
  assert.match(appShellSource, /data-auto-approve-collapsed-warning/);
});
