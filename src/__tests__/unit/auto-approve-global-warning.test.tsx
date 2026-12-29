import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement, useEffect, useSyncExternalStore } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { NavRail } from '../../components/layout/NavRail';
import { GeneralSection } from '../../components/settings/GeneralSection';
import { Switch } from '../../components/ui/switch';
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
    getElementById: () => null,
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

function mountGeneralAndNavRail() {
  const router = createMockRouter([]);
  let navRoot!: ReactTestRenderer;
  let generalRoot!: ReactTestRenderer;
  const wrap = (child: React.ReactNode) => createElement(
    PathnameContext.Provider,
    { value: '/settings' },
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
            createElement(TooltipProvider, null, child),
          ),
        ),
      ),
    ),
  );
  return {
    async mount() {
      await act(async () => {
        navRoot = create(wrap(createElement(NavRail, { open: true, width: 240 })));
        generalRoot = create(wrap(createElement(GeneralSection)));
      });
      roots.push(navRoot, generalRoot);
      return { navRoot, generalRoot };
    },
    async unmountGeneral() {
      await act(async () => {
        generalRoot.unmount();
      });
      const idx = roots.indexOf(generalRoot);
      if (idx >= 0) roots.splice(idx, 1);
    },
  };
}

test('GeneralSection stale false GET arriving after enable and unmount does not clear global warning', async () => {
  resetAutoApproveWarningForTest({ enabled: false, loaded: false });
  const heldGets: Array<ReturnType<typeof deferred<Response>>> = [];
  let persistedValue = '';
  let releaseHeldGets = false;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/settings/app') && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body || '{}')) as { settings?: Record<string, string> };
      persistedValue = body.settings?.[AUTO_APPROVE_SETTING_KEY] ?? '';
      return Response.json({ success: true });
    }
    if (url.includes('/api/settings/app')) {
      if (!releaseHeldGets) {
        const d = deferred<Response>();
        heldGets.push(d);
        return d.promise;
      }
      return Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: persistedValue } });
    }
    if (url.includes('/api/chat/sessions')) {
      return Response.json({ sessions: [] });
    }
    return Response.json({});
  }) as typeof fetch;

  const harness = mountGeneralAndNavRail();
  const { navRoot, generalRoot } = await harness.mount();
  assert.ok(heldGets.length >= 1, 'expected initial settings GET to be in flight');

  // Toggle on and confirm via AlertDialogAction
  const autoApproveSwitch = generalRoot.root.findAllByType(Switch)[0];
  await act(async () => {
    autoApproveSwitch.props.onCheckedChange(true);
  });
  releaseHeldGets = true;
  persistedValue = 'true';
  await act(async () => {
    setAutoApproveWarningSnapshot(true);
    window.dispatchEvent(new Event(AUTO_APPROVE_CHANGED_EVENT));
    await Promise.resolve();
  });

  // Unmount GeneralSection before stale GETs resolve
  await harness.unmountGeneral();

  // Verify warning is visible before releasing stale GETs
  assert.equal(getAutoApproveWarning(), true);
  assert.equal(navRoot.root.findByType('aside').props['data-auto-approve-warning'], 'true');
  assert.equal(
    navRoot.root.findAllByProps({ 'data-testid': 'auto-approve-warning-icon' }).filter((n) => n.type === 'button').length,
    1,
  );

  // Release all held stale GETs returning false
  await act(async () => {
    for (const d of heldGets) {
      d.resolve(Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: '' } }));
    }
    await Promise.resolve();
    await Promise.resolve();
  });

  // Warning must remain enabled
  assert.equal(getAutoApproveWarning(), true);
  assert.equal(navRoot.root.findByType('aside').props['data-auto-approve-warning'], 'true');
  assert.equal(
    navRoot.root.findAllByProps({ 'data-testid': 'auto-approve-warning-icon' }).filter((n) => n.type === 'button').length,
    1,
  );
});

test('GeneralSection stale true GET arriving after disable and unmount does not restore global warning', async () => {
  resetAutoApproveWarningForTest({ enabled: true, loaded: true });
  const heldGets: Array<ReturnType<typeof deferred<Response>>> = [];
  let persistedValue = 'true';
  let releaseHeldGets = false;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/settings/app') && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body || '{}')) as { settings?: Record<string, string> };
      persistedValue = body.settings?.[AUTO_APPROVE_SETTING_KEY] ?? '';
      return Response.json({ success: true });
    }
    if (url.includes('/api/settings/app')) {
      if (!releaseHeldGets) {
        const d = deferred<Response>();
        heldGets.push(d);
        return d.promise;
      }
      return Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: persistedValue } });
    }
    if (url.includes('/api/chat/sessions')) {
      return Response.json({ sessions: [] });
    }
    return Response.json({});
  }) as typeof fetch;

  const harness = mountGeneralAndNavRail();
  const { navRoot, generalRoot } = await harness.mount();
  assert.ok(heldGets.length >= 1, 'expected initial settings GET to be in flight');

  // Toggle off directly (triggers PUT immediately without confirmation dialog)
  releaseHeldGets = true;
  const autoApproveSwitch = generalRoot.root.findAllByType(Switch)[0];
  await act(async () => {
    autoApproveSwitch.props.onCheckedChange(false);
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(persistedValue, '');

  // Unmount GeneralSection before stale GETs resolve
  await harness.unmountGeneral();

  assert.equal(getAutoApproveWarning(), false);
  assert.equal(navRoot.root.findByType('aside').props['data-auto-approve-warning'], undefined);
  assert.equal(
    navRoot.root.findAllByProps({ 'data-testid': 'auto-approve-warning-icon' }).filter((n) => n.type === 'button').length,
    0,
  );

  // Release all held stale GETs returning true
  await act(async () => {
    for (const d of heldGets) {
      d.resolve(Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: 'true' } }));
    }
    await Promise.resolve();
    await Promise.resolve();
  });

  // Warning must stay cleared
  assert.equal(getAutoApproveWarning(), false);
  assert.equal(navRoot.root.findByType('aside').props['data-auto-approve-warning'], undefined);
  assert.equal(
    navRoot.root.findAllByProps({ 'data-testid': 'auto-approve-warning-icon' }).filter((n) => n.type === 'button').length,
    0,
  );
});

test('clicking warning icon while on /settings#about switches SettingsLayout to general tab', async () => {
  resetAutoApproveWarningForTest({ enabled: true, loaded: true });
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

  // Simulate being on /settings#about with a mock history.replaceState
  const win = window as unknown as {
    location: { href: string; origin: string; hash: string };
    history: { replaceState: (data: unknown, unused: string, url?: string | URL | null) => void };
  };
  win.location.href = 'http://localhost/settings#about';
  win.location.hash = '#about';
  win.history = {
    replaceState: (_data, _unused, url) => {
      if (typeof url === 'string') {
        const hashIdx = url.indexOf('#');
        win.location.hash = hashIdx >= 0 ? url.slice(hashIdx) : '';
        win.location.href = `http://localhost${url}`;
      }
    },
  };

  const pushed: string[] = [];
  const router = createMockRouter(pushed);
  const wrap = (child: React.ReactNode) => createElement(
    PathnameContext.Provider,
    { value: '/settings' },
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
            createElement(TooltipProvider, null, child),
          ),
        ),
      ),
    ),
  );

  const settingsHashConsumer = function SettingsHashHarness() {
    const activeSection = useSyncExternalStore(
      (callback) => {
        window.addEventListener('hashchange', callback);
        return () => window.removeEventListener('hashchange', callback);
      },
      () => window.location.hash.replace('#', '') || 'general',
      () => 'general',
    );
    return createElement(
      'div',
      { 'data-testid': 'active-settings-section', 'data-section': activeSection },
      activeSection === 'general' ? createElement('div', { id: 'auto-approve-setting' }) : null,
    );
  };

  let navRoot!: ReactTestRenderer;
  let settingsRoot!: ReactTestRenderer;
  await act(async () => {
    navRoot = create(wrap(createElement(NavRail, { open: true, width: 240 })));
    settingsRoot = create(wrap(createElement(settingsHashConsumer)));
  });
  roots.push(navRoot, settingsRoot);

  // Initially on About tab, auto-approve-setting card is not rendered
  assert.equal(
    settingsRoot.root.findByProps({ 'data-testid': 'active-settings-section' }).props['data-section'],
    'about',
  );
  assert.equal(settingsRoot.root.findAllByProps({ id: 'auto-approve-setting' }).length, 0);

  // Click warning icon in NavRail
  const warningButton = navRoot.root
    .findAllByProps({ 'data-testid': 'auto-approve-warning-icon' })
    .find((node) => node.type === 'button');
  assert.ok(warningButton);

  await act(async () => {
    warningButton.props.onClick({
      defaultPrevented: false,
      preventDefault: noop,
      stopPropagation: noop,
    });
  });

  assert.deepEqual(pushed, ['/settings#general']);
  assert.equal(win.location.hash, '#general');
  assert.equal(
    settingsRoot.root.findByProps({ 'data-testid': 'active-settings-section' }).props['data-section'],
    'general',
  );
  assert.ok(settingsRoot.root.findAllByProps({ id: 'auto-approve-setting' }).length >= 1);

  // Guarded navigation: if router.push returns false, hash must not change
  pushed.length = 0;
  win.location.hash = '#providers';
  await act(async () => {
    window.dispatchEvent(new Event('hashchange'));
  });
  const blockedRouter = {
    ...router,
    push: () => false,
  } as unknown as AppRouter;
  let blockedNavRoot!: ReactTestRenderer;
  await act(async () => {
    blockedNavRoot = create(
      createElement(
        PathnameContext.Provider,
        { value: '/settings' },
        createElement(
          AppRouterContext.Provider,
          { value: blockedRouter },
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
                createElement(TooltipProvider, null, createElement(NavRail, { open: true, width: 240 })),
              ),
            ),
          ),
        ),
      ),
    );
  });
  roots.push(blockedNavRoot);
  const blockedWarningButton = blockedNavRoot.root
    .findAllByProps({ 'data-testid': 'auto-approve-warning-icon' })
    .find((node) => node.type === 'button');
  assert.ok(blockedWarningButton);
  await act(async () => {
    blockedWarningButton.props.onClick({
      defaultPrevented: false,
      preventDefault: noop,
      stopPropagation: noop,
    });
  });
  assert.equal(win.location.hash, '#providers');
  assert.equal(
    settingsRoot.root.findByProps({ 'data-testid': 'active-settings-section' }).props['data-section'],
    'providers',
  );
});

test('auto-approve warning retries once on window focus after initial 503 failure and stops after loaded', async () => {
  resetAutoApproveWarningForTest({ enabled: false, loaded: false });
  let settingsCalls = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/settings/app')) {
      settingsCalls += 1;
      if (settingsCalls === 1) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: 'true' } });
    }
    return Response.json({});
  }) as typeof fetch;

  let seen = false;
  function Reader() {
    const enabled = useAutoApproveWarning();
    useEffect(() => { seen = enabled; }, [enabled]);
    return null;
  }

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(Reader));
  });
  roots.push(root);

  assert.equal(settingsCalls, 1);
  assert.equal(getAutoApproveWarningState().loaded, false);
  assert.equal(seen, false);

  // Focus triggers a single retry when still unloaded
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(settingsCalls, 2);
  assert.equal(getAutoApproveWarningState().loaded, true);
  assert.equal(seen, true);

  // Once loaded, subsequent focus events must NOT trigger redundant fetches
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
  });
  assert.equal(settingsCalls, 2);
});

test('clicking warning icon while on /settings#general scrolls #auto-approve-setting into view', async () => {
  resetAutoApproveWarningForTest({ enabled: true, loaded: true });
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

  let scrolledIntoView = 0;
  (document as unknown as { getElementById: (id: string) => unknown }).getElementById = (id: string) => {
    if (id === 'auto-approve-setting') {
      return {
        scrollIntoView: () => { scrolledIntoView += 1; },
      };
    }
    return null;
  };
  const win = window as unknown as {
    location: { href: string; origin: string; hash: string };
    history: { replaceState: (data: unknown, unused: string, url?: string | URL | null) => void };
  };
  win.location.href = 'http://localhost/settings#general';
  win.location.hash = '#general';
  win.history = { replaceState: noop };

  const router = createMockRouter([]);
  let navRoot!: ReactTestRenderer;
  await act(async () => {
    navRoot = create(
      createElement(
        PathnameContext.Provider,
        { value: '/settings' },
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
                createElement(TooltipProvider, null, createElement(NavRail, { open: true, width: 240 })),
              ),
            ),
          ),
        ),
      ),
    );
  });
  roots.push(navRoot);

  const warningButton = navRoot.root
    .findAllByProps({ 'data-testid': 'auto-approve-warning-icon' })
    .find((node) => node.type === 'button');
  assert.ok(warningButton);

  await act(async () => {
    warningButton.props.onClick({
      defaultPrevented: false,
      preventDefault: noop,
      stopPropagation: noop,
    });
  });

  assert.equal(scrolledIntoView, 1);
});

test('force refresh reconciles after indeterminate PUT network error without reusing stale GET or retrying PUT', async () => {
  resetAutoApproveWarningForTest({ enabled: false, loaded: true });
  const staleGet = deferred<Response>();
  let tracking = false;
  let trackedGetCalls = 0;
  let putCalls = 0;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/settings/app') && init?.method === 'PUT') {
      if (String(init.body || '').includes(AUTO_APPROVE_SETTING_KEY)) {
        putCalls += 1;
        throw new TypeError('connectionreset');
      }
      return Response.json({ success: true });
    }
    if (url.includes('/api/settings/app')) {
      if (!tracking) {
        return Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: '' } });
      }
      trackedGetCalls += 1;
      if (trackedGetCalls === 1) {
        // Pre-save in-flight stale GET that would return false
        return staleGet.promise;
      }
      // Authoritative GET issued by force refresh returns persisted true
      return Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: 'true' } });
    }
    if (url.includes('/api/chat/sessions')) {
      return Response.json({ sessions: [] });
    }
    return Response.json({});
  }) as typeof fetch;

  const { navRoot } = await mountGeneralAndNavRail().mount();
  tracking = true;

  // Kick off an in-flight GET before the PUT fails
  const staleRefreshPromise = refreshAutoApproveWarning();
  assert.equal(trackedGetCalls, 1);

  // Simulate GeneralSection PUT catching a network error and invoking force refresh
  await act(async () => {
    try {
      await fetch('/api/settings/app', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { [AUTO_APPROVE_SETTING_KEY]: 'true' } }),
      });
    } catch {
      await refreshAutoApproveWarning({ force: true });
    }
  });

  // Must not retry PUT; must issue a brand-new authoritative GET
  assert.equal(putCalls, 1);
  assert.equal(trackedGetCalls, 2);
  assert.equal(getAutoApproveWarning(), true);
  assert.equal(getAutoApproveWarningState().loaded, true);
  assert.equal(navRoot.root.findByType('aside').props['data-auto-approve-warning'], 'true');
  assert.equal(
    navRoot.root.findAllByProps({ 'data-testid': 'auto-approve-warning-icon' }).filter((n) => n.type === 'button').length,
    1,
  );

  // Releasing the earlier stale false GET must NOT clear the reconciled warning
  await act(async () => {
    staleGet.resolve(Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: '' } }));
    await staleRefreshPromise;
    await Promise.resolve();
  });
  assert.equal(getAutoApproveWarning(), true);
  assert.equal(navRoot.root.findByType('aside').props['data-auto-approve-warning'], 'true');
});

test('explicit HTTP 500 on PUT keeps previous state and forced refresh failure marks unloaded for retry', async () => {
  resetAutoApproveWarningForTest({ enabled: true, loaded: true });
  let tracking = false;
  let trackedGetCalls = 0;
  let putCalls = 0;
  let failNextGet = true;

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/api/settings/app') && init?.method === 'PUT') {
      if (String(init.body || '').includes(AUTO_APPROVE_SETTING_KEY)) {
        putCalls += 1;
        return new Response('Internal Server Error', { status: 500 });
      }
      return Response.json({ success: true });
    }
    if (url.includes('/api/settings/app')) {
      if (!tracking) {
        return Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: 'true' } });
      }
      trackedGetCalls += 1;
      if (failNextGet) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return Response.json({ settings: { [AUTO_APPROVE_SETTING_KEY]: 'true' } });
    }
    if (url.includes('/api/chat/sessions')) {
      return Response.json({ sessions: [] });
    }
    return Response.json({});
  }) as typeof fetch;

  const { generalRoot } = await mountGeneralAndNavRail().mount();
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  tracking = true;

  // Toggle off hits explicit HTTP 500 -> keeps enabled=true and loaded=true, no extra forced GET
  const autoApproveSwitch = generalRoot.root.findAllByType(Switch)[0];
  await act(async () => {
    autoApproveSwitch.props.onCheckedChange(false);
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(putCalls, 1);
  assert.equal(trackedGetCalls, 0);
  assert.equal(getAutoApproveWarning(), true);
  assert.equal(getAutoApproveWarningState().loaded, true);

  // Forced refresh failure marks loaded=false so subsequent focus can retry once
  await act(async () => {
    await refreshAutoApproveWarning({ force: true });
  });
  assert.equal(trackedGetCalls, 1);
  assert.equal(getAutoApproveWarningState().loaded, false);
  assert.equal(getAutoApproveWarning(), true);

  failNextGet = false;
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(trackedGetCalls, 2);
  assert.equal(getAutoApproveWarningState().loaded, true);
  assert.equal(getAutoApproveWarning(), true);
});
