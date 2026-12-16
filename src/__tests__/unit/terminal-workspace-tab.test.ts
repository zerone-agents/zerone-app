import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { I18nContext } from '../../components/layout/I18nProvider';
import type { TerminalController } from '../../hooks/useTerminal';
import { translate, type TranslationKey } from '../../i18n';

type ModuleLoader = {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};

const nodeRequire = createRequire(import.meta.url);
const moduleLoader = nodeRequire('node:module') as ModuleLoader;
const originalLoad = moduleLoader._load;
let renderedTerminal: TerminalController | null = null;
let renderedActive: boolean | null = null;
let instanceMounts = 0;
let instanceUnmounts = 0;
moduleLoader._load = (request, parent, isMain) => {
  if (request === '@/components/terminal/TerminalInstance') {
    return {
      TerminalInstance: ({ terminal, active }: { terminal: TerminalController; active: boolean }) => {
        renderedTerminal = terminal;
        renderedActive = active;
        useEffect(() => {
          instanceMounts++;
          return () => { instanceUnmounts++; };
        }, []);
        return createElement('terminal-instance', { 'data-active': active });
      },
    };
  }
  return originalLoad.call(moduleLoader, request, parent, isMain);
};
let TerminalWorkspaceTab: typeof import('../../components/workspace/TerminalWorkspaceTab').TerminalWorkspaceTab;
try {
  ({ TerminalWorkspaceTab } = nodeRequire('../../components/workspace/TerminalWorkspaceTab') as typeof import('../../components/workspace/TerminalWorkspaceTab'));
} finally {
  moduleLoader._load = originalLoad;
}

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

const source = readFileSync('src/components/workspace/TerminalWorkspaceTab.tsx', 'utf8');
const roots: ReactTestRenderer[] = [];
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  renderedTerminal = null;
  renderedActive = null;
  instanceMounts = 0;
  instanceUnmounts = 0;
});

function installTerminalAPI(options: { available?: boolean; create?: () => Promise<void>; kill?: () => Promise<void> } = {}) {
  const creates: Array<{ id: string; cwd: string; cols: number; rows: number }> = [];
  const kills: string[] = [];
  let dataCallback: ((data: { id: string; data: string }) => void) | null = null;
  let exitCallback: ((data: { id: string; code: number }) => void) | null = null;
  const terminal = {
    getCapabilities: async () => ({ available: options.available ?? true }),
    create: async (opts: { id: string; cwd: string; cols: number; rows: number }) => {
      creates.push(opts);
      await options.create?.();
    },
    write: () => {},
    resize: async () => {},
    kill: async (id: string) => {
      kills.push(id);
      await options.kill?.();
    },
    onData: (callback: (data: { id: string; data: string }) => void) => {
      dataCallback = callback;
      return () => { dataCallback = null; };
    },
    onExit: (callback: (data: { id: string; code: number }) => void) => {
      exitCallback = callback;
      return () => { exitCallback = null; };
    },
  };
  globalThis.window = { electronAPI: { terminal } } as unknown as Window & typeof globalThis;
  return {
    creates,
    kills,
    emitExit: (id: string, code: number) => exitCallback?.({ id, code }),
    emitData: (id: string, data: string) => dataCallback?.({ id, data }),
  };
}

async function renderTab(overrides: Partial<Parameters<typeof TerminalWorkspaceTab>[0]> = {}) {
  const props: Parameters<typeof TerminalWorkspaceTab>[0] = {
    tab: { id: 'terminal', kind: 'terminal', title: '终端 1', state: {} },
    active: true,
    workspaceOpen: true,
    cwd: '/repo',
    sessionId: 'session',
    ...overrides,
  };
  const i18n = {
    locale: 'zh' as const,
    setLocale: () => {},
    t: (key: TranslationKey) => translate('zh', key),
  };
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(
      I18nContext.Provider,
      { value: i18n },
      createElement(TerminalWorkspaceTab, props),
    ));
  });
  roots.push(root);
  return {
    root,
    update: async (next: Partial<Parameters<typeof TerminalWorkspaceTab>[0]>) => {
      await act(async () => {
        root.update(createElement(
          I18nContext.Provider,
          { value: i18n },
          createElement(TerminalWorkspaceTab, { ...props, ...next }),
        ));
      });
    },
  };
}

function textOf(root: ReactTestRenderer): string {
  return JSON.stringify(root.toJSON());
}

test('terminal Tab creates only while the workspace and Tab are active', () => {
  assert.match(source, /active=\{active && workspaceOpen\}/);
  assert.match(source, /useTerminal\(\{/);
  assert.match(source, /tabId: tab\.id/);
});

test('terminal Tab renders the unavailable state without creating a process', () => {
  assert.match(source, /terminal\.available/);
  assert.match(source, /terminal\.notAvailable/);
});

test('terminal Tab blocks creation while inactive or collapsed and preserves its mounted instance', async () => {
  const api = installTerminalAPI();
  const tab = await renderTab({ active: false });
  assert.equal(renderedActive, false);
  await act(async () => { await renderedTerminal!.create(80, 24); });
  assert.equal(api.creates.length, 0);

  await tab.update({ active: true, workspaceOpen: false });
  assert.equal(renderedActive, false);
  await act(async () => { await renderedTerminal!.create(80, 24); });
  assert.equal(api.creates.length, 0);

  await tab.update({ active: true, workspaceOpen: true });
  await act(async () => { await renderedTerminal!.create(80, 24); });
  assert.equal(api.creates.length, 1);
  const firstId = api.creates[0].id;
  assert.equal(renderedTerminal!.connected, true);

  const mounts = instanceMounts;
  await tab.update({ active: false, workspaceOpen: true });
  assert.equal(renderedActive, false);
  assert.equal(instanceMounts, mounts);
  assert.equal(instanceUnmounts, 0);
  assert.equal(renderedTerminal!.connected, true);
  assert.deepEqual(api.kills, []);
  assert.equal(firstId, api.creates[0].id);
});

test('terminal Tab shows unavailable capability without mounting or creating a PTY', async () => {
  const api = installTerminalAPI({ available: false });
  const { root } = await renderTab();
  assert.match(textOf(root), /终端仅在桌面应用中可用/);
  assert.equal(renderedTerminal, null);
  assert.equal(api.creates.length, 0);
});

test('terminal Tab shows unavailable outside Electron without attempting IPC creation', async () => {
  globalThis.window = {} as Window & typeof globalThis;
  const { root } = await renderTab();
  assert.match(textOf(root), /终端仅在桌面应用中可用/);
  assert.equal(renderedTerminal, null);
});

test('terminal Tab asks for a working directory and does not mount a blank terminal when cwd is empty', async () => {
  const api = installTerminalAPI();
  const { root } = await renderTab({ cwd: '' });
  assert.match(textOf(root), /请先选择工作目录，再打开终端/);
  assert.equal(renderedTerminal, null);
  assert.equal(api.creates.length, 0);
});

test('terminal Tab preserves its identity after natural exit and recreates with a new terminal ID', async () => {
  const api = installTerminalAPI();
  const tab = { id: 'terminal', kind: 'terminal' as const, title: '终端 7', state: {} };
  const { root } = await renderTab({ tab });
  await act(async () => { await renderedTerminal!.create(80, 24); });
  const firstId = api.creates[0].id;
  await act(async () => { api.emitExit(firstId, 0); });
  assert.match(textOf(root), /终端已退出/);
  assert.equal(tab.title, '终端 7');

  const mounts = instanceMounts;
  await act(async () => { root.root.findByProps({ 'aria-label': '重新创建终端' }).props.onClick(); });
  assert.equal(instanceUnmounts, 1);
  assert.equal(instanceMounts, mounts + 1);
  assert.doesNotMatch(textOf(root), /终端已退出/);
  assert.deepEqual(api.kills, [firstId]);

  await act(async () => { await renderedTerminal!.create(80, 24); });
  assert.equal(api.creates.length, 2);
  assert.notEqual(api.creates[1].id, firstId);
  assert.equal(renderedTerminal!.connected, true);
});

test('terminal Tab remounts xterm before asynchronous recreate cleanup finishes', async () => {
  let resolveKill!: () => void;
  const pendingKill = new Promise<void>(resolve => { resolveKill = resolve; });
  const api = installTerminalAPI({ kill: () => pendingKill });
  const { root } = await renderTab();
  await act(async () => { await renderedTerminal!.create(80, 24); });
  const firstId = api.creates[0].id;
  await act(async () => { api.emitExit(firstId, 0); });
  const previousController = renderedTerminal;
  const mountsBeforeRecreate = instanceMounts;

  await act(async () => { root.root.findByProps({ 'aria-label': '重新创建终端' }).props.onClick(); });
  assert.equal(instanceUnmounts, 1);
  assert.equal(instanceMounts, mountsBeforeRecreate + 1);
  assert.deepEqual(api.kills, [firstId]);
  const replacement = renderedTerminal;
  assert.ok(replacement);
  assert.notEqual(replacement, previousController);
  await act(async () => { await replacement.create(80, 24); });
  assert.equal(api.creates.length, 2);
  assert.notEqual(api.creates[1].id, firstId);
  assert.equal(renderedTerminal!.connected, true);
  await act(async () => { resolveKill(); await pendingKill; });
});

test('terminal Tab shows create errors and retries by resetting the same Tab runtime', async () => {
  let attempts = 0;
  const api = installTerminalAPI({ create: async () => {
    attempts++;
    if (attempts === 1) throw new Error('spawn failed');
  } });
  const { root } = await renderTab();
  await act(async () => {
    await assert.rejects(renderedTerminal!.create(80, 24), /spawn failed/);
  });
  assert.match(textOf(root), /无法启动终端/);
  assert.ok(root.root.findByProps({ 'aria-label': '重试' }));

  await act(async () => { root.root.findByProps({ 'aria-label': '重试' }).props.onClick(); });
  assert.doesNotMatch(textOf(root), /无法启动终端/);
  assert.equal(instanceUnmounts, 1);

  await act(async () => { await renderedTerminal!.create(80, 24); });
  assert.equal(api.creates.length, 2);
  assert.equal(renderedTerminal!.error, null);
  assert.equal(renderedTerminal!.connected, true);
});

test('terminal lifecycle messages have matching Chinese and English translations', () => {
  assert.equal(translate('zh', 'terminal.exited'), '终端已退出');
  assert.equal(translate('en', 'terminal.exited'), 'Terminal has exited');
  assert.equal(translate('zh', 'terminal.recreate'), '重新创建终端');
  assert.equal(translate('en', 'terminal.recreate'), 'Recreate terminal');
  assert.equal(translate('zh', 'terminal.chooseWorkingDirectory'), '请先选择工作目录，再打开终端');
  assert.equal(translate('en', 'terminal.chooseWorkingDirectory'), 'Choose a working directory before opening a terminal.');
});
