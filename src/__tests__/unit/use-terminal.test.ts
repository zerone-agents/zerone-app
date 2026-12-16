import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect, useLayoutEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useTerminal, type UseTerminalOptions } from '../../hooks/useTerminal';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const roots: ReactTestRenderer[] = [];

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => { root.unmount(); });
  }
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
});

function installTerminalAPI(options: {
  available?: boolean;
  error?: string;
  create?: (opts: { id: string; cwd: string; cols: number; rows: number }) => Promise<void>;
} = {}) {
  const calls: string[] = [];
  const creates: Array<{ id: string; cwd: string; cols: number; rows: number }> = [];
  const writes: Array<{ id: string; data: string }> = [];
  const resizes: Array<{ id: string; cols: number; rows: number }> = [];
  const kills: string[] = [];
  let dataCallback: ((data: { id: string; data: string }) => void) | null = null;
  let exitCallback: ((data: { id: string; code: number }) => void) | null = null;
  const unsubscribed: string[] = [];
  const terminal = {
    getCapabilities: async () => {
      calls.push('getCapabilities');
      return { available: options.available ?? true, error: options.error };
    },
    create: async (opts: { id: string; cwd: string; cols: number; rows: number }) => {
      calls.push('create');
      creates.push(opts);
      await options.create?.(opts);
    },
    write: (id: string, data: string) => {
      calls.push('write');
      writes.push({ id, data });
    },
    resize: async (id: string, cols: number, rows: number) => {
      calls.push('resize');
      resizes.push({ id, cols, rows });
    },
    kill: async (id: string) => {
      calls.push('kill');
      kills.push(id);
    },
    onData: (callback: (data: { id: string; data: string }) => void) => {
      calls.push('onData');
      dataCallback = callback;
      return () => {
        calls.push('unsubscribeData');
        unsubscribed.push('unsubscribeData');
        dataCallback = null;
      };
    },
    onExit: (callback: (data: { id: string; code: number }) => void) => {
      calls.push('onExit');
      exitCallback = callback;
      return () => {
        calls.push('unsubscribeExit');
        unsubscribed.push('unsubscribeExit');
        exitCallback = null;
      };
    },
  };
  globalThis.window = { electronAPI: { terminal } } as unknown as Window & typeof globalThis;
  return {
    calls, creates, writes, resizes, kills, unsubscribed,
    emitData: (id: string, data: string) => dataCallback?.({ id, data }),
    emitExit: (id: string, code: number) => exitCallback?.({ id, code }),
  };
}

async function renderHarness(options: UseTerminalOptions) {
  let controller!: ReturnType<typeof useTerminal>;
  function Harness(props: UseTerminalOptions) {
    const current = useTerminal(props);
    useEffect(() => { controller = current; }, [current]);
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Harness, options)); });
  roots.push(root);
  return {
    get controller() { return controller; },
    update: async (next: UseTerminalOptions) => {
      await act(async () => { root.update(createElement(Harness, next)); });
    },
    unmount: async () => {
      roots.splice(roots.indexOf(root), 1);
      await act(async () => { root.unmount(); });
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

test('useTerminal creates only while active and kills on unmount', async () => {
  const calls: string[] = [];
  Reflect.set(globalThis, 'window', {
    electronAPI: {
      terminal: {
        getCapabilities: async () => ({ available: true }),
        create: async () => { calls.push('create'); },
        write: () => calls.push('write'),
        resize: async () => calls.push('resize'),
        kill: async () => calls.push('kill'),
        onData: () => () => {},
        onExit: () => () => {},
      },
    },
  });
  function Harness({ active }: { active: boolean }) {
    const current = useTerminal({ tabId: 'tab', sessionId: 'session', cwd: '/tmp', active });
    useEffect(() => {
      if (active && current.available) void current.create(80, 24);
    }, [active, current]);
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Harness, { active: false })); });
  roots.push(root);
  assert.deepEqual(calls, []);
  await act(async () => { root.update(createElement(Harness, { active: true })); });
  assert.deepEqual(calls, ['create']);
  await act(async () => { root.unmount(); roots.pop(); });
  assert.deepEqual(calls, ['create', 'kill']);
});

test('useTerminal refuses IPC creation while inactive', async () => {
  const api = installTerminalAPI();
  const harness = await renderHarness({ tabId: 'tab', sessionId: 'session', cwd: '/tmp', active: false });
  await act(async () => { await harness.controller.create(80, 24); });
  assert.deepEqual(api.creates, []);
  assert.deepEqual(api.calls, ['getCapabilities']);
});

test('useTerminal fails closed outside Electron without terminal IPC', async () => {
  globalThis.window = {} as Window & typeof globalThis;
  const harness = await renderHarness({ tabId: 'tab', sessionId: 'session', cwd: '/tmp', active: true });
  await act(async () => {
    await harness.controller.create(80, 24);
    harness.controller.write('input');
    await harness.controller.resize(100, 30);
    await harness.controller.kill();
  });
  assert.equal(harness.controller.isElectron, false);
  assert.equal(harness.controller.available, false);
  assert.equal(harness.controller.connected, false);
});

test('useTerminal exposes unavailable terminal capability errors', async () => {
  installTerminalAPI({ available: false, error: 'binding missing' });
  const harness = await renderHarness({ tabId: 'tab', sessionId: 'session', cwd: '/tmp', active: true });
  await act(async () => { await harness.controller.create(80, 24); });
  assert.equal(harness.controller.isElectron, true);
  assert.equal(harness.controller.available, false);
  assert.equal(harness.controller.error, 'binding missing');
});

test('useTerminal clears create failures when ownership identity changes', async () => {
  installTerminalAPI({ create: async () => { throw new Error('spawn failed'); } });
  const harness = await renderHarness({ tabId: 'tab-a', sessionId: 'session-a', cwd: '/tmp', active: true });
  await act(async () => {
    await assert.rejects(harness.controller.create(80, 24), /spawn failed/);
  });
  assert.equal(harness.controller.error, 'spawn failed');
  await harness.update({ tabId: 'tab-b', sessionId: 'session-b', cwd: '/tmp', active: true });
  assert.equal(harness.controller.error, null);
});

test('useTerminal coalesces concurrent creation attempts', async () => {
  const api = installTerminalAPI();
  const harness = await renderHarness({ tabId: 'tab', sessionId: 'session', cwd: '/tmp', active: true });
  await act(async () => {
    await Promise.all([harness.controller.create(80, 24), harness.controller.create(100, 30)]);
  });
  assert.equal(api.creates.length, 1);
});

test('useTerminal kills a deferred creation that resolves after unmount', async () => {
  const creation = deferred<void>();
  const api = installTerminalAPI({ create: () => creation.promise });
  const harness = await renderHarness({ tabId: 'tab', sessionId: 'session', cwd: '/tmp', active: true });
  let pending!: Promise<void>;

  await act(async () => {
    pending = harness.controller.create(80, 24);
    await Promise.resolve();
  });
  assert.equal(api.creates.length, 1);
  const id = api.creates[0].id;
  assert.deepEqual(api.kills, []);

  await harness.unmount();
  assert.deepEqual(api.kills, [id]);

  await act(async () => {
    creation.resolve();
    await pending;
  });
  assert.deepEqual(api.kills, [id, id]);
  assert.equal(harness.controller.connected, false);
});

test('useTerminal keeps an explicit kill effective when deferred creation resolves', async () => {
  const creation = deferred<void>();
  const api = installTerminalAPI({ create: () => creation.promise });
  const harness = await renderHarness({ tabId: 'tab', sessionId: 'session', cwd: '/tmp', active: true });
  let pending!: Promise<void>;

  await act(async () => {
    pending = harness.controller.create(80, 24);
    await Promise.resolve();
  });
  const id = api.creates[0].id;

  await act(async () => { await harness.controller.kill(); });
  assert.deepEqual(api.kills, [id]);
  assert.equal(harness.controller.connected, false);

  await act(async () => {
    creation.resolve();
    await pending;
  });
  assert.deepEqual(api.kills, [id, id]);
  assert.equal(harness.controller.connected, false);
});

test('useTerminal resets ownership when tab or session identity changes', async () => {
  const api = installTerminalAPI();
  const harness = await renderHarness({ tabId: 'tab-a', sessionId: 'session-a', cwd: '/repo', active: true });
  await act(async () => { await harness.controller.create(80, 24); });
  const firstId = api.creates[0].id;

  await harness.update({ tabId: 'tab-a', sessionId: 'session-b', cwd: '/repo', active: true });
  assert.deepEqual(api.kills, [firstId]);
  assert.equal(harness.controller.connected, false);
  assert.equal(harness.controller.exited, false);

  await act(async () => { await harness.controller.create(80, 24); });
  const secondId = api.creates[1].id;
  assert.match(secondId, /^term:session-b:tab-a:\d+$/);

  await harness.update({ tabId: 'tab-b', sessionId: 'session-b', cwd: '/repo', active: true });
  assert.deepEqual(api.kills, [firstId, secondId]);
  assert.equal(harness.controller.connected, false);
  assert.equal(harness.controller.exited, false);

  await act(async () => { await harness.controller.create(80, 24); });
  assert.match(api.creates[2].id, /^term:session-b:tab-b:\d+$/);
});

test('useTerminal keeps capability errors when ownership identity changes', async () => {
  installTerminalAPI({ available: false, error: 'binding missing' });
  const harness = await renderHarness({ tabId: 'tab-a', sessionId: 'session-a', cwd: '/repo', active: true });
  await harness.update({ tabId: 'tab-b', sessionId: 'session-b', cwd: '/repo', active: true });
  assert.equal(harness.controller.error, 'binding missing');
});

test('useTerminal resets ownership when create runs before the identity effect', async () => {
  const api = installTerminalAPI();
  let controller!: ReturnType<typeof useTerminal>;
  function Harness(props: UseTerminalOptions & { createOnLayout: boolean }) {
    const current = useTerminal(props);
    useEffect(() => { controller = current; }, [current]);
    useLayoutEffect(() => {
      if (props.createOnLayout && current.available) void current.create(80, 24);
    }, [current, props.createOnLayout]);
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(Harness, {
      tabId: 'tab-a',
      sessionId: 'session-a',
      cwd: '/repo',
      active: true,
      createOnLayout: false,
    }));
  });
  roots.push(root);
  await act(async () => { await controller.create(80, 24); });
  assert.equal(api.creates.length, 1);
  const firstId = api.creates[0].id;

  await act(async () => {
    root.update(createElement(Harness, {
      tabId: 'tab-b',
      sessionId: 'session-b',
      cwd: '/repo',
      active: true,
      createOnLayout: true,
    }));
  });
  assert.deepEqual(api.kills, [firstId]);
  assert.equal(api.creates.length, 2);
  assert.match(api.creates[1].id, /^term:session-b:tab-b:\d+$/);
});

test('useTerminal distinguishes ownership identities that a joined key would collide', async () => {
  const api = installTerminalAPI();
  const harness = await renderHarness({ tabId: 'c', sessionId: 'a:b', cwd: '/repo', active: true });
  await act(async () => { await harness.controller.create(80, 24); });
  const firstId = api.creates[0].id;

  await harness.update({ tabId: 'b:c', sessionId: 'a', cwd: '/repo', active: true });
  assert.deepEqual(api.kills, [firstId]);
  assert.equal(harness.controller.connected, false);
  await act(async () => { await harness.controller.create(80, 24); });
  assert.match(api.creates[1].id, /^term:a:b%3Ac:\d+$/);
});

test('useTerminal owns its session-scoped PTY and routes only its events', async () => {
  const api = installTerminalAPI();
  const harness = await renderHarness({ tabId: 'tab', sessionId: 'session', cwd: '/project', active: true });
  await act(async () => { await harness.controller.create(90, 25); });
  assert.equal(api.creates.length, 1);
  const id = api.creates[0].id;
  assert.match(id, /^term:session:tab:\d+$/);
  assert.deepEqual(api.creates[0], { id, cwd: '/project', cols: 90, rows: 25 });
  assert.equal(harness.controller.connected, true);

  const output: string[] = [];
  await act(async () => { harness.controller.setOnData((data) => output.push(data)); });
  await act(async () => {
    api.emitData('another-terminal', 'ignored');
    api.emitData(id, 'owned output');
    harness.controller.write('ls\n');
    await harness.controller.resize(100, 30);
    api.emitExit(id, 0);
  });
  assert.deepEqual(output, ['owned output']);
  assert.deepEqual(api.writes, [{ id, data: 'ls\n' }]);
  assert.deepEqual(api.resizes, [{ id, cols: 100, rows: 30 }]);
  assert.equal(harness.controller.exited, true);
  assert.equal(harness.controller.connected, false);

  await act(async () => { harness.controller.setOnData(() => {}); });
  await act(async () => { await harness.controller.kill(); });
  assert.deepEqual(api.kills, [id]);
  assert.ok(api.unsubscribed.includes('unsubscribeData'));
  assert.ok(api.unsubscribed.includes('unsubscribeExit'));
});

test('useTerminal recreates after natural exit with released ownership and a new ID', async () => {
  const api = installTerminalAPI();
  const harness = await renderHarness({ tabId: 'tab', sessionId: 'session', cwd: '/project', active: true });
  await act(async () => { await harness.controller.create(80, 24); });
  const firstId = api.creates[0].id;
  await act(async () => { api.emitExit(firstId, 0); });
  assert.equal(harness.controller.exited, true);

  await act(async () => { await harness.controller.kill(); });
  assert.equal(harness.controller.exited, false);
  assert.equal(harness.controller.connected, false);
  assert.deepEqual(api.kills, [firstId]);

  await act(async () => { await harness.controller.create(80, 24); });
  assert.equal(api.creates.length, 2);
  assert.notEqual(api.creates[1].id, firstId);
  assert.equal(harness.controller.connected, true);
});
