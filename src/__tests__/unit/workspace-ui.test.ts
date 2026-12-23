import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { beforeEach } from 'node:test';
import { createElement } from 'react';
import { createRequire } from 'node:module';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { WorkspaceTabBar } from '../../components/workspace/WorkspaceTabBar';
import { OpenInWorkspaceBrowser } from '../../components/ai-elements/open-in-workspace-browser';
import { WorkspaceLauncher } from '../../components/workspace/WorkspaceLauncher';
import { BrowserWorkspaceTab } from '../../components/workspace/BrowserWorkspaceTab';
import { I18nContext } from '../../components/layout/I18nProvider';
import { PanelContext, type PanelContextValue } from '../../hooks/usePanel';
import type { RightWorkspaceController } from '../../hooks/useRightWorkspace';
import { initialState } from '../../lib/workspace/reducer';
import type { WorkspaceState, WorkspaceTab } from '../../lib/workspace/types';
import { translate, type TranslationKey } from '../../i18n';

type ModuleLoader = {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};

const nodeRequire = createRequire(import.meta.url);
const moduleLoader = nodeRequire('node:module') as ModuleLoader;
const originalLoad = moduleLoader._load;
const terminalWorkspaceTab = (props: { active: boolean; workspaceOpen: boolean; cwd: string; sessionId: string }) => (
  createElement('terminal-workspace-tab', props)
);
moduleLoader._load = (request, parent, isMain) => {
  if (request === './TerminalWorkspaceTab') return { TerminalWorkspaceTab: terminalWorkspaceTab };
  if (request === '@/components/layout/panels/PreviewPanel') {
    return { PreviewPanel: ({ tabId }: { tabId: string }) => createElement('div', { 'data-preview-tab': tabId }) };
  }
  if (request === '@/components/chat/SessionGitPanel') return { SessionGitPanel: () => null };
  if (request === '@/components/chat/SessionTodoPanel') return { SessionTodoPanel: () => null };
  if (request === '@/components/project/FileTree') {
    return { FileTree: ({ instanceId }: { instanceId: string }) => createElement('div', { instanceId }) };
  }
  return originalLoad.call(moduleLoader, request, parent, isMain);
};
let RightWorkspacePanel: typeof import('../../components/workspace/RightWorkspacePanel').RightWorkspacePanel;
try {
  ({ RightWorkspacePanel } = nodeRequire('../../components/workspace/RightWorkspacePanel') as typeof import('../../components/workspace/RightWorkspacePanel'));
} finally {
  moduleLoader._load = originalLoad;
}

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

const roots: ReactTestRenderer[] = [];
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');

beforeEach(() => {
  globalThis.document = {
    activeElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document;
});

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
});

function browserTab(id: string, title: string): WorkspaceTab {
  return { id, kind: 'browser', title, state: {} };
}

function fileTab(id = 'file', mode: 'file' | 'diff' = 'file'): WorkspaceTab {
  return {
    id,
    kind: 'file',
    title: 'a.ts',
    state: { currentPath: '/repo/a.ts', mode, revision: null, treeVisible: true },
  };
}

function terminalTab(id = 'terminal'): WorkspaceTab {
  return { id, kind: 'terminal', title: 'terminal:1', state: {} };
}

function diffsTab(): WorkspaceTab {
  return {
    id: 'changes', kind: 'diffs', title: 'diffs',
    state: { currentPath: '/repo/a.ts', mode: 'diff', revision: 'abc1234', treeVisible: false },
  };
}

function controllerFor(state: WorkspaceState, overrides: Partial<RightWorkspaceController> = {}): RightWorkspaceController {
  return {
    sessionId: 'session',
    state,
    terminalAvailable: true,
    openWorkspace: () => {},
    closeWorkspace: () => {},
    toggleWorkspace: () => {},
    createTab: () => 'created',
    activateTab: () => {},
    requestCloseTab: () => true,
    setBrowserTitle: () => {},
    selectFile: () => true,
    setTreeVisible: () => {},
    setWidth: () => {},
    setFileTreeWidth: () => {},
    registerDiscardGuard: () => {},
    confirmNavigation: () => true,
    ...overrides,
  };
}

async function render(element: ReturnType<typeof createElement>) {
  let root!: ReactTestRenderer;
  const panelContext = {
    rightWorkspace: controllerFor(initialState),
    chatListOpen: true,
    workingDirectory: '/repo',
    workspaceDirectory: '',
    sessionId: 'session',
    resolveBaseDir: () => '/repo',
  } as unknown as PanelContextValue;
  await act(async () => {
    root = create(createElement(PanelContext.Provider, { value: panelContext }, element));
  });
  roots.push(root);
  return root;
}

function installWindow(innerWidth: number) {
  let currentWidth = innerWidth;
  const listeners = new Map<string, Set<EventListener>>();
  const target = {
    get innerWidth() { return currentWidth; },
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
    cancelAnimationFrame: clearTimeout,
    addEventListener(type: string, listener: EventListener) {
      const entries = listeners.get(type) ?? new Set<EventListener>();
      entries.add(listener);
      listeners.set(type, entries);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
  } as unknown as Window & typeof globalThis;
  globalThis.window = target;
  return {
    resize(nextWidth: number) {
      currentWidth = nextWidth;
      for (const listener of listeners.get('resize') ?? []) listener({ type: 'resize' } as Event);
    },
  };
}

async function renderPanel(state: WorkspaceState, overrides: Partial<RightWorkspaceController> = {}, chatListOpen = true, viewportWidth = 1400, panelOverrides: Partial<PanelContextValue> = {}) {
  installWindow(viewportWidth);
  const controller = controllerFor(state, overrides);
  const panelContext = {
    rightWorkspace: controller,
    chatListOpen,
    workingDirectory: '/repo',
    workspaceDirectory: '',
    sessionId: 'session',
    resolveBaseDir: () => '/repo',
    ...panelOverrides,
  } as unknown as PanelContextValue;
  const root = await render(createElement(PanelContext.Provider, { value: panelContext }, createElement(RightWorkspacePanel)));
  return { root, controller };
}

function textOf(root: ReactTestRenderer): string {
  return JSON.stringify(root.toJSON());
}

test('only an explicit click opens an HTTP chat link in the current Electron workspace', async () => {
  const calls: unknown[] = [];
  const controller = controllerFor(initialState, {
    createTab(kind, options) { calls.push([kind, options]); return 'new'; },
    openWorkspace() { calls.push('opened'); },
  });
  const renderLink = (href: string) => render(createElement(PanelContext.Provider, {
    value: { rightWorkspace: controller, sessionId: 'session' } as PanelContextValue,
  }, createElement(OpenInWorkspaceBrowser, { href })));
  const href = 'http://localhost:8081/details?item=3#section';
  globalThis.window = { location: { origin: 'http://localhost:3000' } } as Window & typeof globalThis;
  assert.equal((await renderLink(href)).toJSON(), null);
  Object.defineProperty(window, 'electronAPI', { value: { browser: {} } });
  for (const unsupported of ['file:///tmp/file', '/settings', 'https://user@example.org/', 'http://localhost:3000/api']) {
    assert.equal((await renderLink(unsupported)).toJSON(), null);
  }
  const link = await renderLink(href);
  assert.deepEqual(calls, []);
  await act(async () => link.root.findByType('button').props.onClick());
  assert.deepEqual(calls, [['browser', { url: href }], 'opened']);
});

test('Tab bar exposes tab semantics and closes only the requested Tab', async () => {
  const calls: string[] = [];
  const controller = {
    state: {
      ...initialState,
      open: true,
      tabs: [{ id: 'one', kind: 'browser', title: 'browser:1', state: {} }],
      activeTabId: 'one',
    },
    activateTab: (id: string) => calls.push(`activate:${id}`),
    requestCloseTab: (id: string) => { calls.push(`close:${id}`); return true; },
  } as unknown as Parameters<typeof WorkspaceTabBar>[0]['controller'];
  const root = await render(createElement(WorkspaceTabBar, { controller }));
  const tablist = root.root.findByProps({ role: 'tablist' });
  assert.ok(tablist);
  const close = root.root.findByProps({ 'aria-label': '关闭 浏览器 1' });
  await act(async () => close.props.onClick({ stopPropagation() {} }));
  assert.deepEqual(calls, ['close:one']);
});

test('Tab bar drags from blank space without capturing Tab or action controls', async () => {
  const controller = controllerFor({
    ...initialState,
    open: true,
    tabs: [browserTab('one', 'browser:1')],
    activeTabId: 'one',
  });
  const root = await render(createElement(WorkspaceTabBar, { controller }));
  const bar = root.root.findByProps({ 'data-workspace-tab-bar': true });
  assert.equal(bar.props.style.WebkitAppRegion, 'drag');
  assert.ok(Object.hasOwn(bar.props.style, 'paddingLeft'));
  const tablist = root.root.findByProps({ role: 'tablist' });
  assert.equal(tablist.props.style.WebkitAppRegion, 'no-drag');
  assert.equal(tablist.props.className.includes('flex-1'), false);
  const spacer = root.root.findByProps({ 'data-workspace-tab-drag-spacer': true });
  assert.equal(spacer.props['aria-hidden'], true);
  assert.equal(spacer.props.className.includes('flex-1'), true);
  assert.equal(spacer.props.className.includes('self-stretch'), true);
  assert.ok(spacer.parent);
  assert.equal(spacer.parent.props.className.includes('self-stretch'), true);
  assert.notEqual(spacer.props.style?.WebkitAppRegion, 'no-drag');
  for (const tab of root.root.findAll(node => node.props.role === 'tab')) {
    assert.equal(tab.props.style.WebkitAppRegion, 'no-drag');
  }
  assert.equal(
    root.root.findByProps({ 'data-workspace-tab-actions': true }).props.style.WebkitAppRegion,
    'no-drag',
  );
});

test('Tab bar renders translated peer labels and keyboard navigation targets', async () => {
  const calls: string[] = [];
  const controller = controllerFor({
    ...initialState,
    open: true,
    tabs: [browserTab('one', 'browser:1'), terminalTab(), fileTab('file', 'diff')],
    activeTabId: 'one',
  }, {
    activateTab: id => calls.push(id),
  });
  const root = await render(createElement(WorkspaceTabBar, { controller }));
  const tabs = root.root.findAll(node => node.props.role === 'tab');
  assert.equal(tabs.length, 3);
  assert.equal(tabs[0].props['aria-selected'], true);
  assert.equal(tabs[0].props.tabIndex, 0);
  assert.equal(tabs[1].props['aria-selected'], false);
  assert.equal(tabs[1].props.tabIndex, -1);
  assert.ok(tabs[0].props.id);
  assert.ok(tabs[0].props['aria-controls']);
  assert.ok(root.root.findByProps({ 'aria-label': '关闭 终端 1' }));
  assert.ok(root.root.findByProps({ 'aria-label': '关闭 a.ts（差异）' }));

  const key = async (value: string) => {
    let prevented = false;
    await act(async () => tabs[0].props.onKeyDown({
      key: value,
      preventDefault() { prevented = true; },
    }));
    assert.equal(prevented, true);
  };
  await key('ArrowRight');
  await key('ArrowLeft');
  await key('Home');
  await key('End');
  assert.deepEqual(calls, ['terminal', 'file', 'one', 'file']);
});

test('Tab bar exposes the new Tab trigger and keeps terminal availability on the controller', async () => {
  const controller = controllerFor({ ...initialState, open: true }, { terminalAvailable: false });
  const root = await render(createElement(WorkspaceTabBar, { controller }));
  const plus = root.root.findByProps({ 'aria-label': '新建标签页' });
  assert.equal(plus.props['aria-haspopup'], 'menu');
  assert.equal(controller.terminalAvailable, false);
});

test('launcher creates supported peer Tabs and conditionally exposes terminal', async () => {
  const calls: string[] = [];
  const unavailableController = controllerFor(initialState, {
    terminalAvailable: false,
    createTab: kind => { calls.push(kind); return 'created'; },
  });
  const unavailable = await render(createElement(WorkspaceLauncher, { controller: unavailableController }));
  assert.equal(unavailable.root.findAll(node => node.type === 'button').length, 3);
  assert.ok(unavailable.root.findByProps({ 'aria-label': '记忆' }));
  await act(async () => unavailable.root.findByProps({ 'aria-label': '浏览器' }).props.onClick());
  assert.deepEqual(calls, ['browser']);

  const availableController = controllerFor(initialState, {
    terminalAvailable: true,
    createTab: kind => { calls.push(kind); return 'created'; },
  });
  const available = await render(createElement(WorkspaceLauncher, { controller: availableController }));
  assert.equal(available.root.findAll(node => node.type === 'button').length, 4);
  await act(async () => available.root.findByProps({ 'aria-label': '终端' }).props.onClick());
  assert.deepEqual(calls, ['browser', 'terminal']);
});

test('browser Tab offers an external address field without embedding an iframe outside Electron', async () => {
  const root = await render(createElement(BrowserWorkspaceTab, {
    tab: { id: 'test', kind: 'browser', title: 'browser:1', state: {} },
    controller: controllerFor(initialState), active: true, directory: '/repo', sessionId: 'session',
  }));
  assert.match(textOf(root), /新标签页/);
  assert.match(textOf(root), /在桌面应用中可直接浏览网页/);
  assert.ok(root.root.findByProps({ 'aria-label': '网址' }));
  assert.equal(root.root.findAll(node => node.type === 'iframe').length, 0);
});

test('workspace keeps inactive Tabs mounted but hidden and closes access to collapsed content', async () => {
  const state: WorkspaceState = {
    ...initialState,
    open: true,
    tabs: [browserTab('one', 'browser:1'), browserTab('two', 'browser:2')],
    activeTabId: 'one',
  };
  const { root } = await renderPanel(state);
  const panels = root.root.findAll(node => node.props.role === 'tabpanel');
  assert.equal(panels.length, 2);
  assert.equal(panels[0].props.hidden, false);
  assert.equal(panels[0].props['aria-hidden'], false);
  assert.equal(panels[1].props.hidden, true);
  assert.equal(panels[1].props['aria-hidden'], true);

  const closed = await renderPanel({ ...state, open: false });
  const aside = closed.root.root.findByType('aside');
  assert.equal(aside.props['aria-hidden'], true);
  assert.equal(aside.props.inert, true);
  assert.equal(aside.props.style.width, 0);
  assert.equal(closed.root.root.findAll(node => node.props.role === 'tabpanel').length, 2);
});

test('empty workspace renders launcher and file Tab mounts preview and shared panels', async () => {
  const empty = await renderPanel({ ...initialState, open: true });
  assert.match(textOf(empty.root), /选择要打开的工作区/);

  const withFile = await renderPanel({
    ...initialState,
    open: true,
    tabs: [fileTab()],
    activeTabId: 'file',
  });
  assert.equal(withFile.root.root.findAll(node => node.props['data-workspace-shared-panels'] === true).length, 1);
  assert.ok(withFile.root.root.findByProps({ 'data-preview-tab': 'file' }));
  assert.ok(withFile.root.root.findByProps({ instanceId: 'file' }));
  assert.ok(withFile.root.root.findByProps({ 'data-workspace-file-tab': 'file' }));
});

test('shared Todo mounts once and hides while a Browser Tab is active', async () => {
  const { root } = await renderPanel({
    ...initialState,
    open: true,
    tabs: [fileTab(), browserTab('browser', 'Browser 1')],
    activeTabId: 'browser',
  });
  const shared = root.root.findAll(node => node.props['data-workspace-shared-panels'] === true);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].props.hidden, true);
  assert.equal(shared[0].props['aria-hidden'], true);
  assert.equal(shared[0].props.inert, true);
});

test('diffs follows the resolved directory, ignoring late responses after navigation', async t => {
  const requests: { url: URL; reply: (isRepo: boolean) => void }[] = [];
  t.mock.method(globalThis, 'fetch', (input: string) => new Promise<Response>(resolve => {
    requests.push({
      url: new URL(input, 'http://localhost'),
      reply: isRepo => resolve(Response.json({ isRepo })),
    });
  }));
  installWindow(1400);
  const controller = controllerFor({ ...initialState, open: true });
  const panel = (workingDirectory: string, workspaceDirectory = '') => createElement(PanelContext.Provider, {
    value: { workingDirectory, workspaceDirectory, rightWorkspace: controller } as PanelContextValue,
  }, createElement(RightWorkspacePanel));
  let root!: ReactTestRenderer;
  await act(async () => { root = create(panel('')); });
  roots.push(root);
  const hasDiffs = () => root.root.findAllByProps({ 'aria-label': '改动' }).length > 0;
  assert.equal(requests.length, 0);
  assert.equal(hasDiffs(), false);
  await act(async () => { root.update(panel('', '/repo')); });
  assert.equal(requests[0].url.searchParams.get('dir'), '/repo');
  assert.equal(requests[0].url.searchParams.get('probe'), '1');
  assert.equal(hasDiffs(), false);
  await act(async () => requests[0].reply(true));
  assert.equal(hasDiffs(), true);
  await act(async () => { root.update(panel('/other')); });
  assert.equal(hasDiffs(), false);
  await act(async () => { root.update(panel('/repo')); });
  assert.equal(hasDiffs(), false);
  await act(async () => requests[2].reply(false));
  await act(async () => requests[1].reply(true));
  assert.equal(hasDiffs(), false);
});

test('a failed Git probe keeps the restored selection pending without activating a terminal', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'unavailable' }, { status: 500 }));
  const close = t.mock.fn(() => true);
  const { root } = await renderPanel({
    ...initialState,
    open: true,
    tabs: [terminalTab(), diffsTab()],
    activeTabId: 'changes',
  }, { requestCloseTab: close });
  assert.equal(root.root.findByType(terminalWorkspaceTab).props.active, false);
  assert.equal(root.root.findByProps({ role: 'tab' }).props['aria-selected'], false);
  assert.equal(close.mock.callCount(), 0);
});

test('a negative probe cannot close a restored diff in another session using the same directory', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'unavailable' }, { status: 503 }));
  fetch.mock.mockImplementationOnce(async () => Response.json({ isRepo: false }));
  const close = t.mock.fn(() => true);
  installWindow(1400);
  const panel = (controller: RightWorkspaceController) => createElement(PanelContext.Provider, {
    value: { workingDirectory: '/repo', sessionId: controller.sessionId, rightWorkspace: controller } as PanelContextValue,
  }, createElement(RightWorkspacePanel));
  let root!: ReactTestRenderer;
  await act(async () => { root = create(panel(controllerFor({ ...initialState, open: true }))); });
  roots.push(root);
  const controller = controllerFor({
    ...initialState, open: true, tabs: [terminalTab(), diffsTab()], activeTabId: 'changes',
  }, { sessionId: 'other', requestCloseTab: close });
  await act(async () => { root.update(panel(controller)); });
  assert.equal(close.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(root.root.findByType(terminalWorkspaceTab).props.active, false);
});

test('terminal Tab receives the active session, resolved cwd, and workspace visibility', async () => {
  const open = await renderPanel({
    ...initialState,
    open: true,
    tabs: [terminalTab()],
    activeTabId: 'terminal',
  });
  const terminal = open.root.root.findByType(terminalWorkspaceTab);
  assert.equal(terminal.props.active, true);
  assert.equal(terminal.props.workspaceOpen, true);
  assert.equal(terminal.props.cwd, '/repo');
  assert.equal(terminal.props.sessionId, 'session');
  assert.equal(open.root.root.findAll(node => node.props['data-workspace-tab-placeholder']).length, 0);

  const fallback = await renderPanel({
    ...initialState,
    open: true,
    tabs: [terminalTab()],
    activeTabId: 'terminal',
  }, {}, true, 1400, { workingDirectory: '', workspaceDirectory: '/workspace' });
  assert.equal(fallback.root.root.findByType(terminalWorkspaceTab).props.cwd, '/workspace');

  const collapsed = await renderPanel({
    ...initialState,
    open: false,
    tabs: [terminalTab()],
    activeTabId: 'terminal',
  });
  const collapsedTerminal = collapsed.root.root.findByType(terminalWorkspaceTab);
  assert.equal(collapsedTerminal.props.active, false);
  assert.equal(collapsedTerminal.props.workspaceOpen, false);
  assert.equal(collapsed.root.root.findByType('aside').props['aria-hidden'], true);
});

test('unknown Tab kind fails instead of falling back to a terminal renderer', async () => {
  const unknown = { id: 'unknown', kind: 'unknown', title: 'terminal:1', state: {} } as unknown as WorkspaceTab;
  await assert.rejects(() => renderPanel({
    ...initialState,
    open: true,
    tabs: [unknown],
    activeTabId: 'unknown',
  }), /Unsupported workspace tab kind/);
});

test('workspace width respects the actual sidebar and switches to an overlay when chat cannot fit', async () => {
  const wide = await renderPanel({ ...initialState, open: true, width: 640 }, {}, true, 1200);
  const wideAside = wide.root.root.findByType('aside');
  assert.equal(wideAside.props.style.width, 640);
  assert.equal(wideAside.props.style.maxWidth, 'calc(100vw - 584px)');
  assert.notEqual(wideAside.props.style.position, 'fixed');

  const collapsedSidebar = await renderPanel({ ...initialState, open: true, width: 640 }, {}, false, 1000);
  assert.equal(collapsedSidebar.root.root.findByType('aside').props.style.width, 640);

  const narrow = await renderPanel({ ...initialState, open: true, width: 640 }, {}, true, 600);
  const narrowAside = narrow.root.root.findByType('aside');
  assert.equal(narrowAside.props.style.position, 'fixed');
  assert.equal(narrowAside.props.style.maxWidth, 576);
});

test('workspace width observer reports grid contribution and cleans up', async () => {
  const originalObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  const observers: FakePanelResizeObserver[] = [];
  class FakePanelResizeObserver {
    element: Element | null = null;
    disconnected = false;

    constructor(private readonly callback: ResizeObserverCallback) {
      observers.push(this);
    }

    observe(element: Element) {
      this.element = element;
    }

    disconnect() {
      this.disconnected = true;
    }

    trigger() {
      this.callback([], this as unknown as ResizeObserver);
    }
  }
  globalThis.ResizeObserver = FakePanelResizeObserver as unknown as typeof ResizeObserver;

  const mount = async (viewportWidth: number, width: () => number, reports: number[]) => {
    const windowControls = installWindow(viewportWidth);
    const panelContext = {
      rightWorkspace: controllerFor({ ...initialState, open: true, width: 640 }),
      chatListOpen: true,
      workingDirectory: '/repo',
      workspaceDirectory: '',
      sessionId: 'session',
      resolveBaseDir: () => '/repo',
    } as unknown as PanelContextValue;
    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(
        createElement(
          PanelContext.Provider,
          { value: panelContext },
          createElement(RightWorkspacePanel, { onGridContributionChange: value => reports.push(value) }),
        ),
        {
          createNodeMock: element => element.type === 'aside'
            ? {
              getBoundingClientRect: () => ({ width: width() }),
              setAttribute() {},
              removeAttribute() {},
            }
            : null,
        },
      );
    });
    return { root, resize: windowControls.resize };
  };

  let normalWidth = 640;
  const reports: number[] = [];
  let normalRoot: ReactTestRenderer | undefined;
  let overlayRoot: ReactTestRenderer | undefined;
  try {
    const mounted = await mount(1400, () => normalWidth, reports);
    normalRoot = mounted.root;
    assert.deepEqual(reports, [640]);

    const expectObserverTransition = async (
      action: () => void,
      expectedReports: number[],
      expectedWidth: number,
    ) => {
      const previous = observers.at(-1);
      const count = observers.length;
      await act(async () => action());
      assert.equal(observers.length, count + 1);
      assert.equal(previous?.disconnected, true);
      assert.equal(expectedReports.at(-1), expectedWidth);
    };

    normalWidth = 600;
    await act(async () => observers[0].trigger());
    assert.equal(reports.at(-1), 600);

    normalWidth = 1160;
    await expectObserverTransition(() => {
      normalRoot!.root.findByProps({ 'aria-label': '全屏' }).props.onClick();
    }, reports, 1160);

    normalWidth = 640;
    await expectObserverTransition(() => {
      normalRoot!.root.findByProps({ 'aria-label': '还原' }).props.onClick();
    }, reports, 640);

    let overlayPanelWidth = 576;
    const overlayReports: number[] = [];
    const { root: narrow, resize } = await mount(600, () => overlayPanelWidth, overlayReports);
    overlayRoot = narrow;
    assert.deepEqual(overlayReports, [0]);
    await expectObserverTransition(() => {
      overlayPanelWidth = 616;
      resize(1200);
    }, overlayReports, 616);
    await expectObserverTransition(() => {
      overlayPanelWidth = 576;
      resize(600);
    }, overlayReports, 0);
    assert.equal(observers.at(-1)?.disconnected, false);
  } finally {
    if (normalRoot) await act(async () => normalRoot?.unmount());
    if (overlayRoot) await act(async () => overlayRoot?.unmount());
    if (originalObserver) Object.defineProperty(globalThis, 'ResizeObserver', originalObserver);
    else Reflect.deleteProperty(globalThis, 'ResizeObserver');
  }
  assert.equal(observers.every(observer => observer.disconnected), true);
});

test('workspace resize separator provides a full-height pointer hit area', async () => {
  const { root } = await renderPanel({ ...initialState, open: true });
  const aside = root.root.findByType('aside');
  const separator = root.root.findByProps({ role: 'separator' });

  assert.match(aside.props.className, /(?:^| )relative(?: |$)/);
  assert.equal(separator.props.className, 'absolute inset-y-0 left-0 z-40 flex');
  assert.equal(separator.findAll(node => node.type === 'div' && typeof node.props.onPointerDown === 'function').length, 1);
});

test('fullscreen changes display width only, restore preserves normal width, and resize persists a new width', async () => {
  const widths: number[] = [];
  const { root, controller } = await renderPanel({ ...initialState, open: true, width: 640 }, {
    setWidth: width => widths.push(width),
  });
  await act(async () => root.root.findByProps({ 'aria-label': '全屏' }).props.onClick());
  assert.equal(root.root.findByType('aside').props.style.width, 1160);
  assert.equal(controller.state.width, 640);
  assert.deepEqual(widths, []);

  await act(async () => root.root.findByProps({ 'aria-label': '还原' }).props.onClick());
  assert.equal(root.root.findByType('aside').props.style.width, 640);
  assert.equal(controller.state.width, 640);

  const separator = root.root.findByProps({ role: 'separator' });
  await act(async () => separator.props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} }));
  assert.deepEqual(widths, [656]);
});

test('workspace labels use the active locale', async () => {
  const controller = controllerFor({ ...initialState, open: true, tabs: [browserTab('one', 'browser:1')], activeTabId: 'one' });
  const context = {
    locale: 'en' as const,
    setLocale: () => {},
    t: (key: TranslationKey, params?: Record<string, string | number>) => translate('en', key, params),
  };
  const root = await render(createElement(I18nContext.Provider, { value: context }, createElement(WorkspaceTabBar, { controller })));
  assert.ok(root.root.findByProps({ 'aria-label': 'Close Browser 1' }));
});
