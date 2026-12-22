import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { evictRightWorkspaceSession, useRightWorkspace } from '../../hooks/useRightWorkspace';
import { workspaceStorageKey } from '../../lib/workspace/snapshot';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const roots: ReactTestRenderer[] = [];

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
}

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else Reflect.deleteProperty(globalThis, 'localStorage');
});

async function renderHarness(initialSessionId = 'session-a', storage = new MemoryStorage()) {
  globalThis.window = new EventTarget() as Window & typeof globalThis;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  let controller!: ReturnType<typeof useRightWorkspace>;
  function Harness({ sessionId }: { sessionId: string }) {
    const current = useRightWorkspace(sessionId);
    useEffect(() => { controller = current; }, [current]);
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Harness, { sessionId: initialSessionId })); });
  roots.push(root);
  return {
    storage,
    get controller() { return controller; },
    update: async (sessionId: string) => {
      await act(() => { root.update(createElement(Harness, { sessionId })); });
    },
  };
}

test('controller creates Tabs, guards close, and closes the last Tab', async () => {
  const harness = await renderHarness();
  let id = '';
  await act(async () => {
    id = harness.controller.createTab('file', { file: { currentPath: '/repo/a.ts' } });
  });
  assert.equal(harness.controller.state.tabs[0].title, 'a.ts');
  await act(async () => {
    harness.controller.registerDiscardGuard(id, () => false);
    assert.equal(harness.controller.requestCloseTab(id), false);
    harness.controller.registerDiscardGuard(id, () => true);
    assert.equal(harness.controller.requestCloseTab(id), true);
  });
  assert.equal(harness.controller.state.open, false);
  assert.equal(harness.controller.state.tabs.length, 0);
});

test('controller restores the snapshot for the active session', async () => {
  const storage = new MemoryStorage();
  storage.setItem('zerone:right-workspace:session-b', JSON.stringify({
    version: 1,
    open: true,
    tabs: [{ id: 'browser', kind: 'browser', title: 'browser:1', state: {} }],
    activeTabId: 'browser',
    width: 700,
    fileTreeWidth: 260,
  }));
  const harness = await renderHarness('session-b', storage);
  assert.equal(harness.controller.state.open, true);
  assert.equal(harness.controller.state.activeTabId, 'browser');
  assert.equal(harness.controller.state.width, 700);
});

test('controller starts closed without a snapshot and persists locale-neutral Tabs', async () => {
  const harness = await renderHarness();
  assert.equal(harness.controller.state.open, false);
  assert.equal(harness.controller.terminalAvailable, false);
  let browser = '';
  let terminal = '';
  await act(async () => {
    browser = harness.controller.createTab('browser');
    terminal = harness.controller.createTab('terminal');
    harness.controller.openWorkspace();
    harness.controller.activateTab(browser);
    harness.controller.setTreeVisible(browser, false);
    harness.controller.setWidth(700);
    harness.controller.setFileTreeWidth(280);
  });
  assert.equal(harness.controller.state.tabs[0].title, 'browser:1');
  assert.equal(harness.controller.state.tabs[1].title, 'terminal:1');
  assert.equal(harness.controller.state.activeTabId, browser);
  assert.notEqual(browser, terminal);
  const saved = JSON.parse(harness.storage.getItem(workspaceStorageKey('session-a'))!);
  assert.equal(saved.version, 1);
  assert.equal(saved.width, 700);
  assert.equal(saved.fileTreeWidth, 280);
});

test('controller guards file selection and checks every navigation guard until one refuses', async () => {
  const harness = await renderHarness();
  let secondCalls = 0;
  await act(async () => {
    const first = harness.controller.createTab('file', { file: { currentPath: '/repo/a.ts' } });
    harness.controller.createTab('browser');
    harness.controller.registerDiscardGuard(first, () => false);
    harness.controller.registerDiscardGuard('missing', () => { secondCalls += 1; return true; });
    assert.equal(harness.controller.selectFile(first, { currentPath: '/repo/b.ts', mode: 'diff', revision: 'abc' }), false);
    assert.equal(harness.controller.confirmNavigation(), false);
  });
  assert.equal(secondCalls, 0);
  assert.equal(harness.controller.state.tabs[0].title, 'a.ts');
  assert.equal(harness.controller.state.tabs[0].kind === 'file' && harness.controller.state.tabs[0].state.currentPath, '/repo/a.ts');
});

test('browser links and page titles stay in memory without changing the saved Tab', async () => {
  const harness = await renderHarness();
  const url = 'https://example.com/reports?temporary=secret';
  let tabId = '';
  await act(async () => {
    tabId = harness.controller.createTab('browser', { url });
    harness.controller.setBrowserTitle(tabId, ' Report\n\u202e' + '📈'.repeat(150));
  });
  const { state } = harness.controller;
  assert.equal(state.activeTabId, tabId);
  const tab = state.tabs[0];
  assert.equal(tab.kind, 'browser');
  assert.equal(tab.state.initialUrl, url);
  assert.equal(tab.state.pageTitle, 'Report  ' + '📈'.repeat(112));
  assert.deepEqual(JSON.parse(harness.storage.getItem(workspaceStorageKey('session-a'))!).tabs, [
    { id: tabId, kind: 'browser', title: 'browser:1', state: {} },
  ]);
  await act(async () => {
    harness.controller.setBrowserTitle(tabId, tab.state.pageTitle!);
    harness.controller.setBrowserTitle('gone', 'ignored');
  });
  assert.strictEqual(harness.controller.state, state);
  await harness.update('session-b');
  await harness.update('session-a');
  assert.strictEqual(harness.controller.state.tabs[0], tab);
});

test('only explicit browser closure or session deletion releases the native page', async () => {
  const harness = await renderHarness('');
  const events: unknown[] = [];
  Object.defineProperty(window, 'electronAPI', { value: { browser: {
    send: (...args: unknown[]) => events.push(args),
    clearSession: (id: string) => events.push(id),
  } } });
  let tabId = '';
  await act(async () => {
    tabId = harness.controller.createTab('browser');
    harness.controller.requestCloseTab(harness.controller.createTab('file'));
    harness.controller.closeWorkspace();
    harness.controller.registerDiscardGuard(tabId, () => false);
    assert.equal(harness.controller.requestCloseTab(tabId), false);
  });
  await harness.update('session-b');
  await harness.update('');
  assert.deepEqual(events, []);
  await act(async () => {
    harness.controller.requestCloseTab(tabId);
    harness.controller.requestCloseTab(tabId);
    evictRightWorkspaceSession('session-b');
  });
  assert.deepEqual(events, [[{ sessionId: '', tabId }, { type: 'close' }], 'session-b']);
});

test('controller caches sessions and clears guards when switching sessions', async () => {
  const harness = await renderHarness('session-a');
  let id = '';
  await act(async () => {
    id = harness.controller.createTab('file');
    harness.controller.openWorkspace();
    harness.controller.registerDiscardGuard(id, () => false);
  });
  await harness.update('session-b');
  assert.equal(harness.controller.state.tabs.length, 0);
  assert.equal(harness.controller.confirmNavigation(), true);
  await harness.update('session-a');
  assert.equal(harness.controller.state.open, true);
  assert.equal(harness.controller.state.tabs[0].id, id);
  await act(async () => {
    assert.equal(harness.controller.requestCloseTab(id), true);
  });
});

test('deleting a session evicts its controller cache and does not recreate the snapshot', async () => {
  const harness = await renderHarness();
  await act(async () => { harness.controller.createTab('browser'); });
  assert.ok(harness.storage.getItem(workspaceStorageKey('session-a')));

  await act(async () => { evictRightWorkspaceSession('session-a'); });
  assert.equal(harness.controller.state.tabs.length, 0);
  assert.equal(harness.storage.getItem(workspaceStorageKey('session-a')), null);

  await act(async () => { harness.controller.openWorkspace(); });
  assert.equal(harness.controller.state.open, true);
  assert.equal(harness.storage.getItem(workspaceStorageKey('session-a')), null);
});

test('controller keeps method identities stable across renders', async () => {
  const harness = await renderHarness();
  const methods = [
    harness.controller.openWorkspace,
    harness.controller.closeWorkspace,
    harness.controller.toggleWorkspace,
    harness.controller.createTab,
    harness.controller.activateTab,
    harness.controller.requestCloseTab,
    harness.controller.setBrowserTitle,
    harness.controller.selectFile,
    harness.controller.setTreeVisible,
    harness.controller.setWidth,
    harness.controller.setFileTreeWidth,
    harness.controller.registerDiscardGuard,
    harness.controller.confirmNavigation,
  ];
  await act(async () => { harness.controller.openWorkspace(); });
  const nextMethods = [
    harness.controller.openWorkspace,
    harness.controller.closeWorkspace,
    harness.controller.toggleWorkspace,
    harness.controller.createTab,
    harness.controller.activateTab,
    harness.controller.requestCloseTab,
    harness.controller.setBrowserTitle,
    harness.controller.selectFile,
    harness.controller.setTreeVisible,
    harness.controller.setWidth,
    harness.controller.setFileTreeWidth,
    harness.controller.registerDiscardGuard,
    harness.controller.confirmNavigation,
  ];
  assert.deepEqual(nextMethods, methods);
});
