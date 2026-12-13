import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { createRequire } from 'node:module';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { I18nContext } from '../../components/layout/I18nProvider';
import { PanelContext, type PanelContextValue } from '../../hooks/usePanel';
import type { RightWorkspaceController } from '../../hooks/useRightWorkspace';
import { translate } from '../../i18n';
import { initialState } from '../../lib/workspace/reducer';
import type { WorkspaceTab } from '../../lib/workspace/types';

type ModuleLoader = {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};

const nodeRequire = createRequire(import.meta.url);
const moduleLoader = nodeRequire('node:module') as ModuleLoader;
const originalLoad = moduleLoader._load;
moduleLoader._load = (request, parent, isMain) => {
  if (request === '@/components/ui/icon') {
    return {
      TreeStructure: () => null,
      SidebarSimple: () => null,
      PencilSimple: () => null,
      Brain: () => null,
      MagnifyingGlass: () => null,
    };
  }
  if (request === '@/components/ui/button') {
    return {
      Button: (input: Record<string, unknown>) => {
        const props = { ...input };
        delete props.asChild;
        return createElement('button', {
          ...props,
          'data-variant': props.variant,
          'data-size': props.size,
        });
      },
    };
  }
  if (request === '@/components/ui/input') {
    return { Input: (props: Record<string, unknown>) => createElement('input', props) };
  }
  if (request === '@/components/ui/tooltip') {
    return {
      Tooltip: ({ children }: { children: unknown }) => children,
      TooltipTrigger: ({ children }: { children: unknown }) => children,
      TooltipContent: () => null,
    };
  }
  if (request === '@/components/layout/WindowControls') {
    return { WindowControls: () => createElement('window-controls') };
  }
  if (request === './SessionExportMenu') return { SessionExportMenu: () => null };
  if (request === '@/hooks/useToast') return { showToast: () => {} };
  if (request === '@/lib/session-cache') return { updateCachedSessionTitle: () => {} };
  return originalLoad.call(moduleLoader, request, parent, isMain);
};
let ChatToolbar: typeof import('../../components/chat/ChatToolbar').ChatToolbar;
try {
  ({ ChatToolbar } = nodeRequire('../../components/chat/ChatToolbar') as typeof import('../../components/chat/ChatToolbar'));
} finally {
  moduleLoader._load = originalLoad;
}

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

const roots: ReactTestRenderer[] = [];
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalFetch = globalThis.fetch;

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  globalThis.fetch = originalFetch;
});

function fileTab(id: string, currentPath: string): WorkspaceTab {
  return {
    id,
    kind: 'file',
    title: currentPath.split(/[\\/]/).pop() || 'file',
    state: { currentPath, mode: 'file', revision: null, treeVisible: true },
  };
}

function installWindow() {
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    electronAPI: { versions: { platform: 'linux' } },
  } as unknown as Window & typeof globalThis;
}

const i18n = {
  locale: 'en' as const,
  setLocale: () => {},
  t: (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) => translate('en', key, params),
};

interface ToolbarOptions {
  tabs?: WorkspaceTab[];
  open?: boolean;
  activeTabId?: string | null;
  sessionId?: string;
}

function buildPanel(options: ToolbarOptions) {
  const tabs = options.tabs ?? [];
  const state = {
    ...initialState,
    open: options.open ?? false,
    tabs,
    activeTabId: options.activeTabId === undefined ? (tabs[0]?.id ?? null) : options.activeTabId,
  };
  const calls: Array<{ type: string; id?: string; kind?: string; options?: unknown }> = [];
  const controller: RightWorkspaceController = {
    state,
    terminalAvailable: false,
    openWorkspace: () => calls.push({ type: 'open' }),
    closeWorkspace: () => calls.push({ type: 'close' }),
    toggleWorkspace: () => calls.push({ type: 'toggle' }),
    createTab: (kind, createOptions) => {
      calls.push({ type: 'create', kind, options: createOptions });
      return 'created';
    },
    activateTab: id => calls.push({ type: 'activate', id }),
    requestCloseTab: () => true,
    selectFile: () => true,
    setTreeVisible: () => {},
    setWidth: () => {},
    setFileTreeWidth: () => {},
    setPreviewWidth: () => {},
    registerDiscardGuard: () => {},
    confirmNavigation: () => true,
  };
  const panel = {
    rightWorkspace: controller,
    chatListOpen: true,
    setChatListOpen: () => {},
    workingDirectory: '/repo',
    setWorkingDirectory: () => {},
    workspaceDirectory: '',
    setWorkspaceDirectory: () => {},
    sessionId: options.sessionId ?? 'session',
    setSessionId: () => {},
    sessionTitle: 'Fixture session',
    setSessionTitle: () => {},
    streamingSessionId: '',
    setStreamingSessionId: () => {},
    pendingApprovalSessionId: '',
    setPendingApprovalSessionId: () => {},
    confirmPreviewNavigation: () => true,
    isUserBound: false,
    setIsUserBound: () => {},
    resolveBaseDir: () => undefined,
  } as unknown as PanelContextValue;
  return { panel, calls };
}

function wrap(panel: PanelContextValue) {
  return createElement(I18nContext.Provider, { value: i18n },
    createElement(PanelContext.Provider, { value: panel }, createElement(ChatToolbar)));
}

async function renderToolbar(options: ToolbarOptions = {}) {
  installWindow();
  const first = buildPanel(options);
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(wrap(first.panel));
  });
  roots.push(root);
  const rerender = async (nextOptions: ToolbarOptions) => {
    const next = buildPanel(nextOptions);
    await act(async () => { root.update(wrap(next.panel)); });
    return next;
  };
  return { root, calls: first.calls, rerender };
}

function deferredFetch() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(res => { resolve = res; });
  globalThis.fetch = (() => promise) as typeof fetch;
  return {
    resolve: (payload: unknown) => resolve(Response.json(payload)),
  };
}

function deferredFetchQueue() {
  const deferreds: Array<{ resolve: (payload: unknown) => void }> = [];
  globalThis.fetch = (() => {
    let resolve!: (value: Response) => void;
    const promise = new Promise<Response>(res => { resolve = res; });
    deferreds.push({ resolve: payload => resolve(Response.json(payload)) });
    return promise;
  }) as typeof fetch;
  return deferreds;
}

function getMemoryButton(root: ReactTestRenderer) {
  const button = root.root.findAll(node => node.type === 'button'
    && node.props['aria-label'] === translate('en', 'fileTree.workspaceMemory'))[0];
  assert.ok(button, 'workspace memory button is rendered');
  return button;
}

async function clickWorkspaceMemory(root: ReactTestRenderer) {
  const button = getMemoryButton(root);
  await act(async () => { button.props.onClick(); });
}

test('workspace memory activates the first normalized matching file Tab and opens the workspace', async () => {
  globalThis.fetch = (async () => Response.json({
    workspacePath: '/repo/.zerone/memories/.workspaces/abc.md',
  })) as typeof fetch;
  const first = fileTab('first', '/repo//.zerone/memories/.workspaces/abc.md');
  const second = fileTab('second', '\\repo\\.zerone\\memories\\.workspaces\\abc.md');
  const { root, calls } = await renderToolbar({ tabs: [first, second], open: false, activeTabId: second.id });

  await clickWorkspaceMemory(root);

  assert.deepEqual(calls, [
    { type: 'activate', id: 'first' },
    { type: 'open' },
  ]);
});

test('workspace memory creates a file Tab with the projection path when no normalized match exists', async () => {
  const workspacePath = '/repo/.zerone/memories/.workspaces/new.md';
  globalThis.fetch = (async () => Response.json({ workspacePath })) as typeof fetch;
  const other = fileTab('other', '/repo/readme.md');
  const { root, calls } = await renderToolbar({ tabs: [other], open: false, activeTabId: 'other' });

  await clickWorkspaceMemory(root);

  assert.deepEqual(calls, [
    { type: 'create', kind: 'file', options: { file: { currentPath: workspacePath } } },
    { type: 'open' },
  ]);
});

test('workspace memory marks the active memory file Tab as open', async () => {
  const memory = fileTab('memory', '/repo/.zerone/memories/.workspaces/abc.md');
  const { root } = await renderToolbar({ tabs: [memory], open: true, activeTabId: 'memory' });
  const button = root.root.findAll(node => node.type === 'button'
    && node.props['aria-label'] === translate('en', 'fileTree.workspaceMemory'))[0];
  assert.ok(button, 'workspace memory button is rendered');
  assert.equal(button.props['data-variant'], 'secondary');
});

test('workspace memory coalesces two rapid clicks into a single create', async () => {
  const workspacePath = '/repo/.zerone/memories/.workspaces/new.md';
  const deferred = deferredFetch();
  const { root, calls } = await renderToolbar({ tabs: [], open: false });
  const button = getMemoryButton(root);

  await act(async () => { button.props.onClick(); });
  await act(async () => { button.props.onClick(); });
  await act(async () => { deferred.resolve({ workspacePath }); });

  assert.deepEqual(calls, [
    { type: 'create', kind: 'file', options: { file: { currentPath: workspacePath } } },
    { type: 'open' },
  ]);
});

test('workspace memory discards a pending open when the active session changes', async () => {
  const workspacePath = '/repo/.zerone/memories/.workspaces/session-a.md';
  const deferred = deferredFetch();
  const { root, calls: sessionACalls, rerender } = await renderToolbar({ sessionId: 'session-a', tabs: [], open: false });
  const button = getMemoryButton(root);

  await act(async () => { button.props.onClick(); });
  const sessionB = await rerender({ sessionId: 'session-b', tabs: [], open: false });
  await act(async () => { deferred.resolve({ workspacePath }); });

  assert.deepEqual(sessionACalls, [], 'session A must not create a Tab after navigation');
  assert.deepEqual(sessionB.calls, [], 'session B must not receive session A\'s memory Tab');
});

test('workspace memory in session A does not block a memory click in session B', async () => {
  const sessionAPath = '/repo/.zerone/memories/.workspaces/session-a.md';
  const sessionBPath = '/repo/.zerone/memories/.workspaces/session-b.md';
  const deferreds = deferredFetchQueue();
  const { root, calls: sessionACalls, rerender } = await renderToolbar({ sessionId: 'session-a', tabs: [], open: false });

  // Start A but leave its projection request pending.
  await act(async () => { getMemoryButton(root).props.onClick(); });
  assert.equal(deferreds.length, 1, 'session A issued its projection request');

  const sessionB = await rerender({ sessionId: 'session-b', tabs: [], open: false });

  // A pending request in A must not block a memory click in B.
  await act(async () => { getMemoryButton(root).props.onClick(); });
  assert.equal(deferreds.length, 2, 'session B issued its own projection request');

  // Resolve B first: it must create and open its own memory Tab.
  await act(async () => { deferreds[1].resolve({ workspacePath: sessionBPath }); });
  assert.deepEqual(sessionB.calls, [
    { type: 'create', kind: 'file', options: { file: { currentPath: sessionBPath } } },
    { type: 'open' },
  ], 'session B opens its own memory Tab');

  // A resolving afterwards must not touch A and must leave B's result unchanged.
  await act(async () => { deferreds[0].resolve({ workspacePath: sessionAPath }); });
  assert.deepEqual(sessionACalls, [], 'session A performs no create/open/activate after navigation');
  assert.deepEqual(sessionB.calls, [
    { type: 'create', kind: 'file', options: { file: { currentPath: sessionBPath } } },
    { type: 'open' },
  ], 'session B result is unchanged by session A resolving later');
});
