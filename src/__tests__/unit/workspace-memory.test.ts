import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useRightWorkspace, type RightWorkspaceController } from '../../hooks/useRightWorkspace';
import { openWorkspaceMemory } from '../../lib/workspace/memory';

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const originalFetch = globalThis.fetch;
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
  globalThis.fetch = originalFetch;
});

async function renderHarness(initialSessionId = 'session-a') {
  globalThis.window = new EventTarget() as Window & typeof globalThis;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: new MemoryStorage() });
  let controller!: RightWorkspaceController;
  function Harness({ sessionId }: { sessionId: string }) {
    const current = useRightWorkspace(sessionId);
    useEffect(() => { controller = current; }, [current]);
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Harness, { sessionId: initialSessionId })); });
  roots.push(root);
  return {
    get controller() { return controller; },
    update: async (sessionId: string) => {
      await act(async () => { root.update(createElement(Harness, { sessionId })); });
    },
  };
}

function createFileTab(controller: RightWorkspaceController, currentPath: string): string {
  let id = '';
  act(() => { id = controller.createTab('file', { file: { currentPath } }); });
  return id;
}

function deferredFetch() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(res => { resolve = res; });
  globalThis.fetch = (() => promise) as typeof fetch;
  return { resolve: (payload: unknown) => resolve(Response.json(payload)) };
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

test('workspace memory activates the first normalized matching file Tab and opens the workspace', async () => {
  globalThis.fetch = (async () => Response.json({
    workspacePath: '/repo/.zerone/memories/.workspaces/abc.md',
  })) as typeof fetch;
  const harness = await renderHarness();
  const first = createFileTab(harness.controller, '/repo//.zerone/memories/.workspaces/abc.md');
  const second = createFileTab(harness.controller, '\\repo\\.zerone\\memories\\.workspaces\\abc.md');
  await act(async () => {
    harness.controller.activateTab(second);
    harness.controller.closeWorkspace();
  });

  let opened = false;
  await act(async () => {
    opened = await openWorkspaceMemory(harness.controller, 'session-a', '/repo');
  });

  assert.equal(opened, true);
  assert.equal(harness.controller.state.activeTabId, first);
  assert.equal(harness.controller.state.open, true);
  assert.equal(harness.controller.state.tabs.length, 2);
});

test('workspace memory creates a file Tab with the projection path when no normalized match exists', async () => {
  const workspacePath = '/repo/.zerone/memories/.workspaces/new.md';
  globalThis.fetch = (async () => Response.json({ workspacePath })) as typeof fetch;
  const harness = await renderHarness();
  createFileTab(harness.controller, '/repo/readme.md');

  let opened = false;
  await act(async () => {
    opened = await openWorkspaceMemory(harness.controller, 'session-a', '/repo');
  });

  assert.equal(opened, true);
  assert.equal(harness.controller.state.open, true);
  assert.equal(harness.controller.state.tabs.length, 2);
  const created = harness.controller.state.tabs[1];
  assert.equal(created.kind, 'file');
  assert.equal(created.kind === 'file' && created.state.currentPath, workspacePath);
});

test('workspace memory opens an existing active memory file Tab', async () => {
  globalThis.fetch = (async () => Response.json({
    workspacePath: '/repo/.zerone/memories/.workspaces/abc.md',
  })) as typeof fetch;
  const harness = await renderHarness();
  const memory = createFileTab(harness.controller, '/repo/.zerone/memories/.workspaces/abc.md');
  await act(async () => { harness.controller.closeWorkspace(); });

  let opened = false;
  await act(async () => {
    opened = await openWorkspaceMemory(harness.controller, 'session-a', '/repo');
  });

  assert.equal(opened, true);
  assert.equal(harness.controller.state.activeTabId, memory);
  assert.equal(harness.controller.state.open, true);
  assert.equal(harness.controller.state.tabs.length, 1);
});

test('workspace memory coalesces two rapid clicks into a single create', async () => {
  const workspacePath = '/repo/.zerone/memories/.workspaces/new.md';
  const deferred = deferredFetch();
  const harness = await renderHarness();
  let first!: Promise<boolean>;
  let second!: Promise<boolean>;

  await act(async () => {
    first = openWorkspaceMemory(harness.controller, 'session-a', '/repo');
    second = openWorkspaceMemory(harness.controller, 'session-a', '/repo');
  });
  assert.equal(await second, false);
  await act(async () => { deferred.resolve({ workspacePath }); });
  assert.equal(await first, true);

  assert.equal(harness.controller.state.tabs.length, 1);
  assert.equal(harness.controller.state.open, true);
});

test('workspace memory discards a pending open when the active session changes', async () => {
  const deferred = deferredFetch();
  const harness = await renderHarness('session-a');
  let pending!: Promise<boolean>;
  await act(async () => {
    pending = openWorkspaceMemory(harness.controller, 'session-a', '/repo');
  });

  await harness.update('session-b');
  await act(async () => { deferred.resolve({ workspacePath: '/repo/.zerone/memories/.workspaces/session-a.md' }); });

  assert.equal(await pending, false);
  assert.equal(harness.controller.state.tabs.length, 0);
  await harness.update('session-a');
  assert.equal(harness.controller.state.tabs.length, 0);
});

test('workspace memory deduplicates against live state after an A to B to A round trip', async () => {
  const memoryPath = '/repo/.zerone/memories/.workspaces/session-a.md';
  const deferred = deferredFetch();
  const harness = await renderHarness('session-a');
  let pending!: Promise<boolean>;
  await act(async () => {
    pending = openWorkspaceMemory(harness.controller, 'session-a', '/repo');
  });

  await harness.update('session-b');
  await harness.update('session-a');
  const memory = createFileTab(harness.controller, memoryPath);
  await act(async () => { deferred.resolve({ workspacePath: memoryPath }); });

  assert.equal(await pending, true);
  assert.equal(harness.controller.state.tabs.length, 1);
  assert.equal(harness.controller.state.activeTabId, memory);
  assert.equal(harness.controller.state.open, true);
});

test('workspace memory in session A does not block a memory click in session B', async () => {
  const sessionAPath = '/repo/.zerone/memories/.workspaces/session-a.md';
  const sessionBPath = '/repo/.zerone/memories/.workspaces/session-b.md';
  const deferreds = deferredFetchQueue();
  const harness = await renderHarness('session-a');
  let pendingA!: Promise<boolean>;
  let pendingB!: Promise<boolean>;

  await act(async () => {
    pendingA = openWorkspaceMemory(harness.controller, 'session-a', '/repo');
  });
  assert.equal(deferreds.length, 1);

  await harness.update('session-b');
  await act(async () => {
    pendingB = openWorkspaceMemory(harness.controller, 'session-b', '/repo');
  });
  assert.equal(deferreds.length, 2);

  await act(async () => { deferreds[1].resolve({ workspacePath: sessionBPath }); });
  assert.equal(await pendingB, true);
  assert.equal(harness.controller.state.tabs.length, 1);
  assert.equal(harness.controller.state.tabs[0].kind === 'file' && harness.controller.state.tabs[0].state.currentPath, sessionBPath);

  await act(async () => { deferreds[0].resolve({ workspacePath: sessionAPath }); });
  assert.equal(await pendingA, false);
  assert.equal(harness.controller.state.tabs.length, 1);
  assert.equal(harness.controller.state.tabs[0].kind === 'file' && harness.controller.state.tabs[0].state.currentPath, sessionBPath);
});
