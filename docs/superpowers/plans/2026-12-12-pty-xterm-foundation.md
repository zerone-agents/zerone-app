# PTY and xterm Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the current `spawn + pipe` terminal backend with a real PTY and replace the ANSI text renderer with xterm.js, exposing reliable capability detection for the future right workspace.

**Architecture:** Add a lazy native PTY loader so Electron can start even when the native binding fails. Keep the existing terminal IPC shape, add a capability query, and make `useTerminal` create at most one PTY per terminal identity only while active. `TerminalInstance` becomes a mounted xterm surface that preserves output across visibility changes.

**Tech Stack:** Electron 43, TypeScript, React 19, `node-pty`, `@xterm/xterm`, `@xterm/addon-fit`, Node test runner, Playwright.

## Global Constraints

- Real PTY and xterm are a blocking prerequisite for the right workspace terminal Tab.
- Keep the IPC operations `create`, `write`, `resize`, `kill`, `onData`, and `onExit`.
- Support macOS, Linux, and Windows packaging.
- `resize(cols, rows)` must reach the real PTY.
- vim, htop, Ctrl+C, Ctrl+D, Tab completion, arrow history, paste, scroll, and selection must work.
- Non-Electron environments must not call terminal IPC.
- Native module load failure must not prevent Electron from starting; capability reporting must fail closed.
- Dependency changes must update both `package.json` and `package-lock.json`.
- All user-facing copy must have Chinese and English i18n keys.
- Each task ends with a passing focused test and a commit.

---

## File Structure

- `electron/pty-loader.ts`: lazy `node-pty` loading and capability reporting.
- `electron/terminal-manager.ts`: multi-instance PTY lifecycle manager.
- `electron/main.ts`: validated terminal IPC and capability handler.
- `electron/preload.ts`: renderer bridge for terminal capabilities.
- `src/types/electron.d.ts`: terminal API types.
- `src/hooks/useTerminal.ts`: active-aware renderer lifecycle.
- `src/components/terminal/TerminalInstance.tsx`: xterm renderer.
- `src/app/layout.tsx`: xterm stylesheet import.
- `src/__tests__/unit/pty-loader.test.ts`: loader failure and success tests.
- `src/__tests__/unit/terminal-manager.test.ts`: injected fake PTY tests.
- `src/__tests__/unit/terminal-manager.native.ts`: real PTY smoke tests.
- `src/__tests__/unit/terminal-ipc-contract.test.ts`: IPC and type contract checks.
- `src/__tests__/unit/use-terminal.test.ts`: active/unmount lifecycle tests.
- `src/__tests__/e2e/terminal.spec.ts`: xterm interaction and resize smoke test.
- `src/components/terminal/TerminalDrawer.tsx`: delete after migration.
- `src/hooks/usePanel.ts`: remove obsolete `terminalOpen` state.
- `src/components/layout/AppShell.tsx`: remove obsolete `terminalOpen` state.
- `src/__tests__/fixtures/*.tsx`: update context fixtures.

### Task 1: Add PTY and xterm dependencies with lazy loading

**Files:**

- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `electron/pty-loader.ts`
- Modify: `scripts/build-electron.mjs`
- Modify: `electron-builder.yml`
- Test: `src/__tests__/unit/pty-loader.test.ts`

**Interfaces:**

- Produces:

```ts
export interface PtyProcess {
  pid: number;
  onData: (callback: (data: string) => void) => { dispose: () => void };
  onExit: (callback: (event: { exitCode: number; signal?: number }) => void) => { dispose: () => void };
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  kill: (signal?: string) => void;
}

export interface NodePtyModule {
  spawn: (
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
      useConpty?: boolean;
    },
  ) => PtyProcess;
}

export type PtyFactory = (
  file: string,
  args: string[],
  options: {
    name: string;
    cols: number;
    rows: number;
    cwd: string;
    env: Record<string, string>;
    useConpty?: boolean;
  },
) => PtyProcess;

export interface TerminalCapabilities {
  available: boolean;
  error?: string;
}

export function createNodePtyFactory(loader: () => NodePtyModule = () => require('node-pty') as NodePtyModule): PtyFactory;
export function readTerminalCapabilities(): TerminalCapabilities;
```

- [ ] **Step 1: Write failing loader tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createNodePtyFactory, readTerminalCapabilities } from '../../../electron/pty-loader';

test('loader returns a factory when node-pty can be required', () => {
  const spawn = () => ({ pid: 1, onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }), write() {}, resize() {}, kill() {} });
  const factory = createNodePtyFactory(() => ({ spawn }));
  assert.equal(typeof factory, 'function');
});

test('loader fails closed when the native binding cannot load', () => {
  const capabilities = readTerminalCapabilities(() => { throw new Error('binding missing'); });
  assert.deepEqual(capabilities, { available: false, error: 'binding missing' });
});

test('node-pty is packaged as an unpacked native resource', () => {
  const builder = readFileSync('electron-builder.yml', 'utf8');
  assert.match(builder, /from: node_modules\/node-pty\//);
  assert.match(builder, /to: node_modules\/node-pty\//);
  assert.match(builder, /\*\*\/node-pty\/\*\*/);
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm run test:unit -- --test-name-pattern="loader|node-pty"`
Expected: FAIL because `electron/pty-loader.ts` does not exist.

- [ ] **Step 3: Install dependencies and implement the lazy loader**

Run:

```bash
npm install node-pty@^1.0.0 @xterm/xterm@^5.5.0 @xterm/addon-fit@^0.10.0
```

Add `"node-pty": true` to `package.json` `allowScripts`, and add this resource to `electron-builder.yml`:

```yaml
extraResources:
  - from: node_modules/node-pty/
    to: node_modules/node-pty/
    filter:
      - "**/*"
asarUnpack:
  - "**/node-pty/**"
```

Create `electron/pty-loader.ts`:

```ts
import { createRequire } from 'node:module';
import path from 'node:path';

export interface PtyProcess {
  pid: number;
  onData: (callback: (data: string) => void) => { dispose: () => void };
  onExit: (callback: (event: { exitCode: number; signal?: number }) => void) => { dispose: () => void };
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  kill: (signal?: string) => void;
}

export interface NodePtyModule {
  spawn: (
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
      useConpty?: boolean;
    },
  ) => PtyProcess;
}

export type PtyFactory = (
  file: string,
  args: string[],
  options: {
    name: string;
    cols: number;
    rows: number;
    cwd: string;
    env: Record<string, string>;
    useConpty?: boolean;
  },
) => PtyProcess;

export interface TerminalCapabilities {
  available: boolean;
  error?: string;
}

let cachedFactory: PtyFactory | null = null;

function defaultNodePtyLoader(): NodePtyModule {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('node-pty') as NodePtyModule;
  } catch (error) {
    if (!process.resourcesPath) throw error;
    const requireResources = createRequire(path.join(process.resourcesPath, 'package.json'));
    return requireResources(path.join(process.resourcesPath, 'node_modules', 'node-pty')) as NodePtyModule;
  }
}

export function createNodePtyFactory(loader: () => NodePtyModule = defaultNodePtyLoader): PtyFactory {
  return (file, args, options) => loader().spawn(file, args, options);
}

export function readTerminalCapabilities(loader: () => NodePtyModule = defaultNodePtyLoader): TerminalCapabilities {
  try {
    if (!cachedFactory) cachedFactory = createNodePtyFactory(loader);
    loader();
    return { available: true };
  } catch (error) {
    return { available: false, error: error instanceof Error ? error.message : String(error) };
  }
}
```

Update `scripts/build-electron.mjs` so the native module remains external:

```ts
const shared = {
  bundle: true,
  platform: 'node',
  target: 'node18',
  external: ['electron', 'better-sqlite3', 'vitest', 'node-pty'],
  sourcemap: true,
  minify: false,
};
```

- [ ] **Step 4: Run loader tests and typecheck**

Run:

```bash
npm run test:unit -- --test-name-pattern="loader|node-pty"
npm run typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json electron/pty-loader.ts scripts/build-electron.mjs electron-builder.yml src/__tests__/unit/pty-loader.test.ts
git commit -m "feat(terminal): 接入 PTY 与 xterm 依赖"
```

### Task 2: Replace TerminalManager with a real PTY lifecycle

**Files:**

- Modify: `electron/terminal-manager.ts`
- Create: `src/__tests__/unit/terminal-manager.test.ts`
- Create: `src/__tests__/unit/terminal-manager.native.ts`
- Modify: `package.json`
- Modify: `package-lock.json` only if the test command changes dependency resolution

**Interfaces:**

- Consumes: `PtyFactory`, `PtyProcess`, `TerminalCapabilities` from `electron/pty-loader.ts`.
- Produces:

```ts
export interface TerminalCreateOptions {
  cwd: string;
  cols: number;
  rows: number;
  env?: Record<string, string>;
}

export class TerminalManager {
  constructor(factory?: () => PtyFactory);
  getCapabilities(): TerminalCapabilities;
  setOnData: (handler: (id: string, data: string) => void) => () => void;
  setOnExit: (handler: (id: string, code: number) => void) => () => void;
  create(id: string, options: TerminalCreateOptions): void;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  kill(id: string): void;
  killAll(): void;
}
```

- [ ] **Step 1: Write failing manager tests with a fake PTY**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TerminalManager } from '../../../electron/terminal-manager';
import type { PtyFactory, PtyProcess } from '../../../electron/pty-loader';

test('TerminalManager writes, resizes, and kills the PTY instance', () => {
  const calls: string[] = [];
  const pty: PtyProcess = {
    pid: 42,
    onData: () => ({ dispose() {} }),
    onExit: () => ({ dispose() {} }),
    write: data => calls.push(`write:${data}`),
    resize: (cols, rows) => calls.push(`resize:${cols}x${rows}`),
    kill: () => calls.push('kill'),
  };
  const factory: PtyFactory = () => pty;
  const manager = new TerminalManager(() => factory);
  manager.create('one', { cwd: process.cwd(), cols: 80, rows: 24 });
  manager.write('one', 'pwd\n');
  manager.resize('one', 120, 40);
  manager.kill('one');
  assert.deepEqual(calls, ['write:pwd\n', 'resize:120x40', 'kill']);
});

test('TerminalManager reports unavailable when the factory throws', () => {
  const manager = new TerminalManager(() => () => { throw new Error('binding missing'); });
  assert.deepEqual(manager.getCapabilities(), { available: false, error: 'binding missing' });
  assert.throws(() => manager.create('one', { cwd: process.cwd(), cols: 80, rows: 24 }), /binding missing/);
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm run test:unit -- --test-name-pattern="TerminalManager"`
Expected: FAIL because the manager still uses `spawn` and has no injected factory.

- [ ] **Step 3: Implement the PTY manager**

Replace `electron/terminal-manager.ts` with a manager that:

- Stores `Map<string, { process: PtyProcess; cwd: string }>`.
- Uses `this.factory()` once per manager.
- Calls `getCapabilities()` before `create`.
- Kills an existing instance before replacing the same ID.
- Resolves the shell exactly as the current manager does.
- Passes `name: 'xterm-256color'`, `cols`, `rows`, `cwd`, `env`, and `useConpty: process.platform === 'win32'`.
- Removes `ZERONE` from the environment.
- Subscribes to PTY data and exit events and disposes subscriptions on kill.
- Implements `resize` by calling `process.resize(cols, rows)`.
- Implements `kill` by calling `process.kill()`.
- Implements `killAll` by iterating over a copy of the map.

- [ ] **Step 4: Add and run a real PTY smoke test**

Add this script to `package.json`:

```json
"test:terminal-native": "cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/terminal-manager.native.ts"
```

Create `src/__tests__/unit/terminal-manager.native.ts`:

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TerminalManager } from '../../../electron/terminal-manager';

function waitForData(manager: TerminalManager, id: string, marker: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${marker}: ${output}`)), 10_000);
    const unsubscribe = manager.setOnData((nextId, data) => {
      if (nextId !== id) return;
      output += data;
      if (output.includes(marker)) {
        clearTimeout(timeout);
        unsubscribe();
        resolve(output);
      }
    });
  });
}

test('real PTY supports output, input, and resize', async () => {
  const manager = new TerminalManager();
  assert.equal(manager.getCapabilities().available, true);
  const id = 'native-smoke';
  manager.create(id, { cwd: process.cwd(), cols: 80, rows: 24 });
  try {
    const first = waitForData(manager, id, '__PTY_READY__');
    manager.write(id, "printf '__PTY_READY__\\n'\n");
    assert.match(await first, /__PTY_READY__/);
    manager.resize(id, 120, 40);
    const second = waitForData(manager, id, '__SIZE_120_40__');
    manager.write(id, "node -e \"console.log('__SIZE_' + process.stdout.columns + '_' + process.stdout.rows + '__')\"\n");
    assert.match(await second, /__SIZE_120_40__/);
  } finally {
    manager.kill(id);
  }
});
```

- [ ] **Step 5: Run focused and native tests**

Run:

```bash
npm run test:unit -- --test-name-pattern="TerminalManager"
npm run test:terminal-native
```

Expected: PASS. The native test may be skipped only on unsupported CI platforms; macOS must run it.

- [ ] **Step 6: Commit**

```bash
git add electron/terminal-manager.ts src/__tests__/unit/terminal-manager.test.ts src/__tests__/unit/terminal-manager.native.ts package.json
git commit -m "feat(terminal): 将终端进程升级为真实 PTY"
```

### Task 3: Expose PTY capability and validate IPC inputs

**Files:**

- Modify: `electron/main.ts`
- Modify: `electron/preload.ts`
- Modify: `src/types/electron.d.ts`
- Create: `src/__tests__/unit/terminal-ipc-contract.test.ts`

**Interfaces:**

- Consumes: `TerminalManager.getCapabilities()`.
- Produces:

```ts
interface ElectronTerminalAPI {
  create: (opts: { id: string; cwd: string; cols: number; rows: number }) => Promise<void>;
  write: (id: string, data: string) => void;
  resize: (id: string, cols: number, rows: number) => Promise<void>;
  kill: (id: string) => Promise<void>;
  getCapabilities: () => Promise<TerminalCapabilities>;
  onData: (callback: (data: { id: string; data: string }) => void) => () => void;
  onExit: (callback: (data: { id: string; code: number }) => void) => () => void;
}
```

- [ ] **Step 1: Write failing IPC contract tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = readFileSync('electron/main.ts', 'utf8');
const preload = readFileSync('electron/preload.ts', 'utf8');
const types = readFileSync('src/types/electron.d.ts', 'utf8');

test('terminal capability IPC is wired through preload and types', () => {
  assert.match(main, /ipcMain\.handle\('terminal:capabilities'/);
  assert.match(preload, /getCapabilities: \(\) => ipcRenderer\.invoke\('terminal:capabilities'\)/);
  assert.match(types, /getCapabilities: \(\) => Promise<TerminalCapabilities>/);
});

test('terminal create validates identity and dimensions', () => {
  assert.match(main, /Number\.isInteger\(opts\.cols\)/);
  assert.match(main, /Number\.isInteger\(opts\.rows\)/);
  assert.match(main, /typeof opts\.id !== 'string'/);
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm run test:unit -- --test-name-pattern="terminal capability IPC"`
Expected: FAIL because the capability handler and validation do not exist.

- [ ] **Step 3: Add the capability handler and validation**

In `electron/main.ts`, register:

```ts
ipcMain.handle('terminal:capabilities', async () => terminalManager.getCapabilities());
```

Replace the create handler with validation:

```ts
ipcMain.handle('terminal:create', async (_event, opts: { id: string; cwd: string; cols: number; rows: number }) => {
  if (typeof opts.id !== 'string' || !opts.id || typeof opts.cwd !== 'string' || !opts.cwd) {
    throw new Error('Invalid terminal identity or working directory');
  }
  if (!Number.isInteger(opts.cols) || !Number.isInteger(opts.rows) || opts.cols <= 0 || opts.rows <= 0) {
    throw new Error('Invalid terminal dimensions');
  }
  terminalManager.create(opts.id, {
    cwd: opts.cwd,
    cols: opts.cols,
    rows: opts.rows,
    env: userShellEnv,
  });
});
```

Validate `terminal:resize` similarly and ignore unknown IDs consistently with `TerminalManager.write`.

In `electron/preload.ts`, add:

```ts
getCapabilities: () => ipcRenderer.invoke('terminal:capabilities'),
```

In `src/types/electron.d.ts`, add:

```ts
getCapabilities: () => Promise<{ available: boolean; error?: string }>;
```

- [ ] **Step 4: Run contract tests and compile Electron**

Run:

```bash
npm run test:unit -- --test-name-pattern="terminal capability IPC"
npm run electron:compile
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add electron/main.ts electron/preload.ts src/types/electron.d.ts src/__tests__/unit/terminal-ipc-contract.test.ts
git commit -m "feat(terminal): 暴露 PTY 能力并校验 IPC"
```

### Task 4: Make useTerminal active-aware and replace the renderer with xterm

**Files:**

- Modify: `src/hooks/useTerminal.ts`
- Modify: `src/components/terminal/TerminalInstance.tsx`
- Modify: `src/app/layout.tsx`
- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`
- Create: `src/__tests__/unit/use-terminal.test.ts`
- Create: `src/__tests__/e2e/terminal.spec.ts`

**Interfaces:**

- Consumes: `window.electronAPI.terminal.getCapabilities()`.
- Produces:

```ts
interface UseTerminalOptions {
  tabId: string;
  sessionId: string;
  cwd: string;
  active: boolean;
}

interface TerminalController {
  isElectron: boolean;
  available: boolean;
  connected: boolean;
  exited: boolean;
  error: string | null;
  create: (cols: number, rows: number) => Promise<void>;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => Promise<void>;
  kill: () => Promise<void>;
  setOnData: (callback: (data: string) => void) => void;
}

export function useTerminal(options: UseTerminalOptions): TerminalController;
```

- [ ] **Step 1: Write failing hook lifecycle tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useTerminal } from '../../hooks/useTerminal';

test('useTerminal creates only while active and kills on unmount', async () => {
  const calls: string[] = [];
  Reflect.set(window, 'electronAPI', {
    terminal: {
      getCapabilities: async () => ({ available: true }),
      create: async () => { calls.push('create'); },
      write: () => calls.push('write'),
      resize: async () => calls.push('resize'),
      kill: async () => calls.push('kill'),
      onData: () => () => {},
      onExit: () => () => {},
    },
  });
  let controller!: ReturnType<typeof useTerminal>;
  function Harness({ active }: { active: boolean }) {
    controller = useTerminal({ tabId: 'tab', sessionId: 'session', cwd: '/tmp', active });
    useEffect(() => {
      if (active && controller.available) void controller.create(80, 24);
    }, [active, controller.available]);
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Harness, { active: false })); });
  assert.deepEqual(calls, []);
  await act(async () => { root.update(createElement(Harness, { active: true })); });
  assert.deepEqual(calls, ['create']);
  await act(async () => { root.unmount(); });
  assert.deepEqual(calls, ['create', 'kill']);
  Reflect.deleteProperty(window, 'electronAPI');
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm run test:unit -- --test-name-pattern="useTerminal creates only"`
Expected: FAIL because `useTerminal` still has the old no-argument signature.

- [ ] **Step 3: Implement the active-aware hook**

Update `useTerminal.ts` to:

- Accept `{ tabId, sessionId, cwd, active }`.
- Read capabilities on mount and when `isElectron` changes.
- Generate `terminalId` as `term-${sessionId}-${tabId}-${Date.now()}` only when creating.
- Subscribe to data and exit events for that ID.
- Expose `create`, `write`, `resize`, `kill`, and `setOnData`.
- Kill only the owned terminal on unmount.
- Never read `terminalOpen` from `usePanel`.

- [ ] **Step 4: Replace TerminalInstance with xterm**

Update `src/app/layout.tsx`:

```ts
import '@xterm/xterm/css/xterm.css';
```

Replace `TerminalInstance.tsx` with an xterm component that:

- Accepts `{ terminal, active }`.
- Creates `Terminal` and `FitAddon` only when first active.
- After xterm is attached to a visible container, calls `terminal.create(cols, rows)` with the fitted dimensions.
- Writes PTY output with `xterm.write(data)`.
- Sends xterm input with `onData(data => terminal.write(data))`.
- Calls `fit()` and `terminal.resize()` only when active and the container has non-zero width.
- Observes container resize with `ResizeObserver`.
- Restores focus when `active` becomes true.
- Updates the xterm theme from the existing resolved theme.
- Keeps the xterm instance mounted while inactive.
- Disposes the xterm instance only on unmount.
- Adds `terminal.createFailed` and `terminal.retry` to both `en.ts` and `zh.ts`, and uses those keys for the error and retry UI.

- [ ] **Step 5: Add xterm interaction smoke coverage**

Add `src/__tests__/e2e/terminal.spec.ts` with a test that:

1. Opens a terminal test route or the first terminal Tag once the workspace plan lands.
2. Types `printf '__XTERM_OK__\\n'`.
3. Expects `__XTERM_OK__` in the xterm screen.
4. Resizes the panel and verifies `process.stdout.columns` / `process.stdout.rows` through the shell.
5. Opens vim, types text, and exits with `:q`.

For this prerequisite plan, keep the test behind `@terminal-native` and run it manually after the workspace exposes the first terminal surface.

- [ ] **Step 6: Run tests and compile**

Run:

```bash
npm run test:unit -- --test-name-pattern="useTerminal"
npm run typecheck
npm run electron:compile
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/hooks/useTerminal.ts src/components/terminal/TerminalInstance.tsx src/app/layout.tsx src/i18n/en.ts src/i18n/zh.ts src/__tests__/unit/use-terminal.test.ts src/__tests__/e2e/terminal.spec.ts
git commit -m "feat(terminal): 使用 xterm 渲染并保留后台会话"
```

### Task 5: Remove obsolete terminal drawer state and verify the foundation

**Files:**

- Delete: `src/components/terminal/TerminalDrawer.tsx`
- Modify: `src/hooks/usePanel.ts`
- Modify: `src/components/layout/AppShell.tsx`
- Modify: `src/__tests__/fixtures/rollback-pending-navigation.tsx`
- Modify: `src/__tests__/fixtures/pending-input-navigation.tsx`
- Modify: `src/__tests__/fixtures/session-input-continuity.tsx`
- Modify: `src/__tests__/fixtures/session-tree-navigation.tsx`

**Interfaces:**

- Consumes: the new `useTerminal` and `TerminalInstance`.
- Produces: no `terminalOpen` or `setTerminalOpen` in `PanelContextValue`.

- [ ] **Step 1: Remove the unused drawer and context state**

Delete `src/components/terminal/TerminalDrawer.tsx`.

Remove these fields from `PanelContextValue`:

```ts
terminalOpen: boolean;
setTerminalOpen: (open: boolean) => void;
```

Remove the corresponding state from `AppShell` and remove `terminalOpen`, `setTerminalOpen` from the panel context value and dependency array.

Update all four context fixtures by deleting the same fields.

- [ ] **Step 2: Keep the shared ANSI renderer dependency**

`ansi-to-react` is still used by `src/components/chat/ToolCallBlock.tsx` and `src/components/ai-elements/terminal.tsx` for chat tool output. Do not uninstall or migrate it in this task; removing it would expand scope into unrelated chat rendering.

- [ ] **Step 3: Run the full verification gate**

Run:

```bash
npm run typecheck
npm run test:unit
npm run lint
npm run test:terminal-native
npm run electron:compile
```

Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/components/terminal/TerminalDrawer.tsx src/hooks/usePanel.ts src/components/layout/AppShell.tsx src/__tests__/fixtures
git commit -m "refactor(terminal): 移除旧底部抽屉状态"
```

---

## Completion Gate

- `node-pty` is packaged as an external native dependency.
- `terminal:capabilities` returns `{ available: false, error }` when the binding cannot load.
- Real PTY resize changes `process.stdout.columns` / `process.stdout.rows`.
- xterm renders full-screen programs and preserves output while hidden.
- `useTerminal` creates only while active and kills only its own PTY.
- `TerminalDrawer` and `terminalOpen` are gone; `ansi-to-react` remains for chat tool output.
- `npm run typecheck`, `npm run test:unit`, `npm run lint`, `npm run test:terminal-native`, and `npm run electron:compile` pass.
