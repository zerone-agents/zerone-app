# Right Workspace Tabs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single file-tree/preview side panel with a session-persisted, multi-Tab right workspace for files, browser placeholders, and real PTY terminals.

**Architecture:** A pure workspace reducer owns Tab metadata and layout. A session-scoped controller persists validated snapshots and owns per-Tab discard guards. All Tab content components stay mounted and are hidden while inactive. File previews are refactored to receive Tab-scoped props, while Git/Todo remain one shared bottom section visible only for file Tabs.

**Tech Stack:** Next.js 16.3.4, React 19, TypeScript, Electron terminal IPC, `@xterm/xterm`, Node test runner, Playwright.

## Global Constraints

- The PTY + xterm foundation plan must be complete before enabling the terminal Tab.
- Workspace Tabs are `file`, `browser`, and `terminal`; all are peers.
- Every created Tab stays mounted; inactive Tabs are hidden.
- A file Tab keeps its own `currentPath`, `mode`, `revision`, `treeVisible`, edit buffer, dirty guard, scroll position, and search state.
- Clicking a file in a file tree changes that Tab only.
- The `+` button opens a type menu and is the only way to create another file Tab.
- File tree and memory hover overlays are removed.
- Git and Todo are one shared bottom section, visible only while a file Tab is active.
- Memory opens an existing normalized memory file Tab or creates a new one.
- External preview is explicit only and preserves the current file Tab.
- No snapshot exists: workspace is closed by default and the toolbar switch opens the blank launcher.
- Closing the last Tab closes the workspace; the toolbar switch remains visible.
- `⌘T / Ctrl+T` toggles the workspace.
- `⌘F` applies only to the active searchable file Tab.
- Same-path file Tabs are allowed; dirty buffers are never silently overwritten.
- Snapshot key is `zerone:right-workspace:<sessionId>` and `version` is `1`.
- `terminalId` is runtime-only and is never persisted.
- Workspace default width is `640px`, minimum `320px`, maximum is viewport minus actual left sidebar minus `320px` conversation minimum minus `24px`.
- File tree default width is `240px`, minimum `200px`, maximum `360px`; preview minimum is `280px`.
- Fullscreen changes display width only and preserves normal width.
- Old file-tree and preview localStorage keys are removed once and are not migrated.
- All user-facing copy has Chinese and English i18n keys.
- Tab semantics, arrow-key navigation, accessible close names, and hidden-Tab focus exclusion are required.

---

## File Structure

- `src/lib/workspace/types.ts`: workspace, Tab, snapshot, action, and controller types.
- `src/lib/workspace/path.ts`: path normalization and title helpers.
- `src/lib/workspace/snapshot.ts`: storage key, validation, serialization, legacy cleanup.
- `src/lib/workspace/reducer.ts`: pure workspace transitions.
- `src/hooks/useTerminalCapabilities.ts`: renderer capability query.
- `src/hooks/useRightWorkspace.ts`: session persistence and guard registry.
- `src/hooks/usePanel.ts`: workspace controller in panel context.
- `src/components/workspace/RightWorkspacePanel.tsx`: two-row panel shell and responsive behavior.
- `src/components/workspace/WorkspaceTabBar.tsx`: accessible Tab bar and actions.
- `src/components/workspace/WorkspaceLauncher.tsx`: blank launcher and type menu.
- `src/components/workspace/BrowserWorkspaceTab.tsx`: browser empty state.
- `src/components/workspace/FileWorkspaceTab.tsx`: file tree plus Tab-scoped preview.
- `src/components/workspace/TerminalWorkspaceTab.tsx`: active-aware terminal Tab.
- `src/components/workspace/WorkspaceSharedPanels.tsx`: shared Git/Todo section.
- `src/components/layout/panels/PreviewPanel.tsx`: Tab-scoped preview implementation.
- `src/components/project/FileTree.tsx`: per-instance tree actions.
- `src/components/project/DirectoryGroupContent.tsx`: instance-aware tree events.
- `src/lib/file-tree-events.ts`: tree event matching helper.
- `src/components/chat/SessionGitPanel.tsx`: explicit active-file props.
- `src/components/chat/ChatSessionShell.tsx`: right workspace integration.
- `src/components/chat/ChatToolbar.tsx`: toolbar layout and memory action.
- `src/components/layout/AppShell.tsx`: workspace state, shortcut, navigation guard.
- `src/components/chat/ChatFilePanel.tsx`: delete after migration.
- `src/__tests__/unit/workspace-*.test.ts`: reducer, snapshot, hook, and helper tests.
- `src/__tests__/e2e/right-workspace.spec.ts`: end-to-end workspace behavior.

### Task 1: Create workspace types, reducer, and validated snapshots

**Files:**

- Create: `src/lib/workspace/types.ts`
- Create: `src/lib/workspace/path.ts`
- Create: `src/lib/workspace/snapshot.ts`
- Create: `src/lib/workspace/reducer.ts`
- Test: `src/__tests__/unit/workspace-reducer.test.ts`
- Test: `src/__tests__/unit/workspace-snapshot.test.ts`
- Test: `src/__tests__/unit/workspace-path.test.ts`

**Interfaces:**

- Produces:

```ts
export type WorkspaceTabKind = 'file' | 'browser' | 'terminal';
export type FilePreviewMode = 'file' | 'diff';

export interface FileTabState {
  currentPath: string | null;
  mode: FilePreviewMode;
  revision: string | null;
  treeVisible: boolean;
}

export type WorkspaceTab =
  | { id: string; kind: 'file'; title: string; state: FileTabState }
  | { id: string; kind: 'browser' | 'terminal'; title: string; state: Record<string, never> };

export interface WorkspaceState {
  open: boolean;
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  width: number;
  fileTreeWidth: number;
  previewWidth: number;
}

export interface WorkspaceSnapshot extends WorkspaceState {
  version: 1;
}

export interface CreateTabOptions {
  title?: string;
  file?: Partial<FileTabState>;
}

export type WorkspaceAction =
  | { type: 'workspace/open' }
  | { type: 'workspace/close' }
  | { type: 'workspace/toggle' }
  | { type: 'workspace/restore'; state: WorkspaceState }
  | { type: 'tab/create'; tab: WorkspaceTab }
  | { type: 'tab/activate'; tabId: string }
  | { type: 'tab/close'; tabId: string }
  | { type: 'file/select'; tabId: string; path: string | null; mode: FilePreviewMode; revision: string | null }
  | { type: 'file/tree-visible'; tabId: string; visible: boolean }
  | { type: 'layout/width'; width: number }
  | { type: 'layout/file-tree-width'; width: number }
  | { type: 'layout/preview-width'; width: number };

export const WORKSPACE_LIMITS = {
  defaultWidth: 640,
  minWidth: 320,
  defaultFileTreeWidth: 240,
  minFileTreeWidth: 200,
  maxFileTreeWidth: 360,
  minPreviewWidth: 280,
} as const;
```

- [ ] **Step 1: Write failing reducer and snapshot tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workspaceReducer } from '../../lib/workspace/reducer';
import { initialState } from '../../lib/workspace/reducer';
import { parseWorkspaceSnapshot, serializeWorkspaceSnapshot } from '../../lib/workspace/snapshot';

test('closing the last Tab closes the workspace', () => {
  let state = workspaceReducer(initialState, { type: 'workspace/open' });
  state = workspaceReducer(state, { type: 'tab/create', tab: { id: 'one', kind: 'browser', title: 'browser:1', state: {} } });
  state = workspaceReducer(state, { type: 'tab/close', tabId: 'one' });
  assert.equal(state.open, false);
  assert.equal(state.activeTabId, null);
  assert.deepEqual(state.tabs, []);
});

test('file selection changes only the target Tab', () => {
  const first = { id: 'one', kind: 'file' as const, title: 'a.ts', state: { currentPath: '/repo/a.ts', mode: 'file' as const, revision: null, treeVisible: true } };
  const second = { id: 'two', kind: 'file' as const, title: 'b.ts', state: { currentPath: '/repo/b.ts', mode: 'file' as const, revision: null, treeVisible: true } };
  let state = workspaceReducer(initialState, { type: 'tab/create', tab: first });
  state = workspaceReducer(state, { type: 'tab/create', tab: second });
  state = workspaceReducer(state, { type: 'file/select', tabId: 'one', path: '/repo/c.ts', mode: 'diff', revision: 'abc' });
  assert.equal(state.tabs[0].kind, 'file');
  assert.deepEqual(state.tabs[0].kind === 'file' ? state.tabs[0].state : null, { currentPath: '/repo/c.ts', mode: 'diff', revision: 'abc', treeVisible: true });
  assert.equal(state.tabs[1].title, 'b.ts');
});

test('snapshot validation rejects unknown versions and duplicate IDs', () => {
  assert.equal(parseWorkspaceSnapshot('{"version":2,"open":true,"tabs":[],"activeTabId":null,"width":640,"fileTreeWidth":240,"previewWidth":400}'), undefined);
  assert.equal(parseWorkspaceSnapshot('{"version":1,"open":true,"tabs":[{"id":"x","kind":"file","title":"a","state":{"currentPath":null,"mode":"file","revision":null,"treeVisible":true}},{"id":"x","kind":"browser","title":"b","state":{}}],"activeTabId":"x","width":640,"fileTreeWidth":240,"previewWidth":400}'), undefined);
});

test('snapshot serialization strips runtime terminal IDs', () => {
  const parsed = parseWorkspaceSnapshot(JSON.stringify({
    version: 1,
    open: true,
    tabs: [{ id: 'term', kind: 'terminal', title: 'terminal:1', state: { terminalId: 'dead-id' } }],
    activeTabId: 'term',
    width: 640,
    fileTreeWidth: 240,
    previewWidth: 400,
  }));
  assert.ok(parsed);
  assert.deepEqual(parsed.tabs[0].state, {});
  assert.deepEqual(JSON.parse(serializeWorkspaceSnapshot(parsed)).tabs[0].state, {});
});
```

- [ ] **Step 2: Run tests and verify they fail**

Run: `npm run test:unit -- --test-name-pattern="workspace"`
Expected: FAIL because the workspace modules do not exist.

- [ ] **Step 3: Implement types, path helpers, reducer, and snapshot validation**

Create `src/lib/workspace/path.ts`:

```ts
export function normalizeWorkspacePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+/g, '/');
}

export function fileTabTitle(path: string | null): string {
  if (!path) return 'file';
  return normalizeWorkspacePath(path).split('/').pop() || path;
}

export function nextNumberedTabTitle(tabs: ReadonlyArray<{ kind: string; title: string }>, kind: 'browser' | 'terminal'): string {
  const prefix = `${kind}:`;
  const max = tabs.reduce((value, tab) => {
    if (tab.kind !== kind || !tab.title.startsWith(prefix)) return value;
    const parsed = Number(tab.title.slice(prefix.length));
    return Number.isInteger(parsed) ? Math.max(value, parsed) : value;
  }, 0);
  return `${prefix}${max + 1}`;
}

export function workspaceTabLabel(
  tab: { kind: string; title: string; state: unknown },
  labels: {
    file: string;
    browser: (number: number) => string;
    terminal: (number: number) => string;
    diff: (name: string) => string;
  },
): string {
  if (tab.kind === 'file') {
    const state = tab.state as { currentPath: string | null; mode: 'file' | 'diff' };
    if (!state.currentPath) return labels.file;
    return state.mode === 'diff' ? labels.diff(tab.title) : tab.title;
  }
  const [kind, rawNumber] = tab.title.split(':');
  const number = Number(rawNumber);
  if (!Number.isInteger(number)) return tab.title;
  return kind === 'browser' ? labels.browser(number) : labels.terminal(number);
}
```

Create `src/lib/workspace/reducer.ts` with:

- `initialState`: closed, no Tabs, `width: 640`, `fileTreeWidth: 240`, `previewWidth: 400`.
- `tab/create`: append and activate.
- `tab/activate`: activate only an existing Tab.
- `tab/close`: remove the Tab; activate the previous neighbor when closing the active Tab; close the workspace when the list becomes empty.
- `file/select`: update only the target file Tab and recompute its title with `fileTabTitle`.
- `file/tree-visible`: update only the target file Tab.
- Layout actions clamp values with `WORKSPACE_LIMITS`.

Create `src/lib/workspace/snapshot.ts` with:

- `workspaceStorageKey(sessionId)`.
- `parseWorkspaceSnapshot(raw)` that validates `version`, `open`, Tab kinds, unique IDs, file state, active Tab, and numeric widths.
- `serializeWorkspaceSnapshot(state)` that always writes `version: 1` and drops unknown state fields.
- `clearLegacyWorkspaceStorage()` that removes `zerone:file-tree-open`, `zerone:file-tree-width`, `zerone:preview-width`, all `zerone:preview-open:<sessionId>` and `zerone:preview-file:<sessionId>` keys, then sets `zerone:right-workspace:legacy-cleared` to `1`.
- All localStorage access is wrapped in `try/catch`.

- [ ] **Step 4: Run focused tests**

Run:

```bash
npm run test:unit -- --test-name-pattern="workspace"
npm run typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/workspace src/__tests__/unit/workspace-reducer.test.ts src/__tests__/unit/workspace-snapshot.test.ts src/__tests__/unit/workspace-path.test.ts
git commit -m "feat(workspace): 建立多 Tag 状态与快照模型"
```

### Task 2: Add the session controller and capability query

**Files:**

- Create: `src/hooks/useTerminalCapabilities.ts`
- Create: `src/hooks/useRightWorkspace.ts`
- Modify: `src/hooks/usePanel.ts`
- Modify: `src/components/layout/AppShell.tsx`
- Test: `src/__tests__/unit/use-right-workspace.test.ts`
- Test: `src/__tests__/unit/use-terminal-capabilities.test.ts`

**Interfaces:**

- Consumes: workspace reducer and snapshot helpers.
- Produces:

```ts
export interface RightWorkspaceController {
  state: WorkspaceState;
  terminalAvailable: boolean;
  openWorkspace: () => void;
  closeWorkspace: () => void;
  toggleWorkspace: () => void;
  createTab: (kind: WorkspaceTabKind, options?: CreateTabOptions) => string;
  activateTab: (tabId: string) => void;
  requestCloseTab: (tabId: string) => boolean;
  selectFile: (tabId: string, path: string | null, mode?: FilePreviewMode, revision?: string | null) => boolean;
  setTreeVisible: (tabId: string, visible: boolean) => void;
  setWidth: (width: number) => void;
  setFileTreeWidth: (width: number) => void;
  setPreviewWidth: (width: number) => void;
  registerDiscardGuard: (tabId: string, guard: (() => boolean) | null) => void;
  confirmNavigation: () => boolean;
}
```

- [ ] **Step 1: Write failing controller tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useRightWorkspace } from '../../hooks/useRightWorkspace';

test('controller creates Tabs, guards close, and closes the last Tab', async () => {
  let controller!: ReturnType<typeof useRightWorkspace>;
  function Harness() {
    controller = useRightWorkspace('session-a');
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Harness)); });
  await act(async () => {
    const id = controller.createTab('file', { file: { currentPath: '/repo/a.ts' } });
    controller.registerDiscardGuard(id, () => false);
    assert.equal(controller.requestCloseTab(id), false);
    controller.registerDiscardGuard(id, () => true);
    assert.equal(controller.requestCloseTab(id), true);
  });
  assert.equal(controller.state.open, false);
  assert.equal(controller.state.tabs.length, 0);
  await act(async () => root.unmount());
});

test('controller restores the snapshot for the active session', async () => {
  const store = new Map<string, string>();
  Reflect.set(globalThis, 'localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() { return store.size; },
  });
  localStorage.setItem('zerone:right-workspace:session-b', JSON.stringify({
    version: 1,
    open: true,
    tabs: [{ id: 'browser', kind: 'browser', title: 'browser:1', state: {} }],
    activeTabId: 'browser',
    width: 700,
    fileTreeWidth: 260,
    previewWidth: 440,
  }));
  let controller!: ReturnType<typeof useRightWorkspace>;
  function Harness() {
    controller = useRightWorkspace('session-b');
    return null;
  }
  let root!: ReactTestRenderer;
  await act(async () => { root = create(createElement(Harness)); });
  assert.equal(controller.state.open, true);
  assert.equal(controller.state.activeTabId, 'browser');
  assert.equal(controller.state.width, 700);
  await act(async () => root.unmount());
});
```

- [ ] **Step 2: Run tests and verify they fail**

Run: `npm run test:unit -- --test-name-pattern="controller"`
Expected: FAIL because `useRightWorkspace` does not exist.

- [ ] **Step 3: Implement capability query and workspace controller**

Create `src/hooks/useTerminalCapabilities.ts`:

```ts
'use client';

import { useEffect, useState } from 'react';

export function useTerminalCapabilities(): boolean {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const api = window.electronAPI?.terminal;
    if (!api?.getCapabilities) return;
    void api.getCapabilities().then(result => {
      if (!cancelled) setAvailable(result.available);
    }).catch(() => {
      if (!cancelled) setAvailable(false);
    });
    return () => { cancelled = true; };
  }, []);
  return available;
}
```

Create `src/hooks/useRightWorkspace.ts` with these behaviors:

- Loads the snapshot for `sessionId` on first render.
- Keeps a `Map<string, WorkspaceState>` cache for session switches.
- Saves the current session after every state change.
- Calls `clearLegacyWorkspaceStorage()` once before loading.
- Creates unique IDs with `crypto.randomUUID()`.
- Creates file Tabs with `fileTabTitle` and browser/terminal Tabs with `nextNumberedTabTitle`.
- Checks the target Tab guard before `requestCloseTab` and `selectFile`.
- `confirmNavigation` checks all registered guards and stops at the first `false`.
- Clears the guard registry when switching sessions.
- Returns `terminalAvailable` from `useTerminalCapabilities`.
- Wraps controller methods in stable `useCallback` references so `AppShell` and consumers do not resubscribe shortcuts on every render.
- Keeps `WorkspaceTab.title` locale-neutral (`file`, `browser:N`, `terminal:N`, or a filename); `WorkspaceTabBar` translates it with `workspaceTabLabel`.

Add `rightWorkspace: RightWorkspaceController` to `PanelContextValue`.

In `AppShell`:

```ts
const rightWorkspace = useRightWorkspace(sessionId);
const confirmPreviewNavigation = useCallback(() => rightWorkspace.confirmNavigation(), [rightWorkspace.confirmNavigation]);
```

Add `rightWorkspace` to the panel context value. Keep the legacy preview fields temporarily so existing components compile until Task 8.

- [ ] **Step 4: Run controller and capability tests**

Run:

```bash
npm run test:unit -- --test-name-pattern="controller"
npm run test:unit -- --test-name-pattern="terminal capabilities"
npm run typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/hooks/useTerminalCapabilities.ts src/hooks/useRightWorkspace.ts src/hooks/usePanel.ts src/components/layout/AppShell.tsx src/__tests__/unit/use-right-workspace.test.ts src/__tests__/unit/use-terminal-capabilities.test.ts
git commit -m "feat(workspace): 增加会话级工作区控制器"
```

### Task 3: Refactor PreviewPanel to Tab-scoped props

**Files:**

- Modify: `src/components/layout/panels/PreviewPanel.tsx`
- Modify: `src/hooks/useFileEdit.ts`
- Test: `src/__tests__/unit/preview-tab-scope.test.ts`
- Test: `src/__tests__/unit/file-edit-external-change.test.ts`

**Interfaces:**

- Consumes: `RightWorkspaceController.registerDiscardGuard`.
- Produces:

```ts
export interface FileTabPreviewProps {
  tabId: string;
  sessionId: string;
  filePath: string | null;
  mode: FilePreviewMode;
  revision: string | null;
  baseDir?: string;
  active: boolean;
  open: boolean;
  maxWidth: number;
  width: number;
  onWidthChange: (width: number) => void;
  onOpenExternal: () => void;
  onOpenFile: (path: string) => void;
  onClose: () => void;
  registerDiscardGuard: (tabId: string, guard: (() => boolean) | null) => void;
}
```

- [ ] **Step 1: Write failing scope tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('src/components/layout/panels/PreviewPanel.tsx', 'utf8');

test('PreviewPanel receives session and Tab identity instead of global preview state', () => {
  assert.match(source, /tabId: string/);
  assert.match(source, /sessionId: string/);
  assert.match(source, /registerDiscardGuard/);
  assert.doesNotMatch(source, /previewFile, previewMode, previewRevision, setPreviewFile/);
});

test('PreviewPanel keeps per-Tab operation identity and active search gating', () => {
  assert.match(source, /JSON\.stringify\(\[tabId, sessionId, filePath, baseDir, mode, revision\]\)/);
  assert.match(source, /useFileSearchShortcut\(canSearchFile && active/);
});

test('external preview does not clear the current Tab', () => {
  assert.match(source, /onOpenExternal\(\)/);
  assert.doesNotMatch(source, /if \(!setPreviewFile\(null\)\) return;/);
});
```

- [ ] **Step 2: Run tests and verify they fail**

Run: `npm run test:unit -- --test-name-pattern="PreviewPanel"`
Expected: FAIL because the component still reads global preview state.

- [ ] **Step 3: Refactor PreviewPanel props and state ownership**

Update `PreviewPanel` to:

- Accept `FileTabPreviewProps`.
- Stop reading `previewFile`, `previewMode`, `previewRevision`, and `setPreviewFile` from `usePanel`.
- Keep reading only `workingDirectory` and other non-preview context values that remain global.
- Set `filePath` from props and `isDiff` from `mode`.
- Include `tabId`, `sessionId`, `filePath`, `baseDir`, `mode`, and `revision` in `usePreviewOperationIdentity`.
- Pass `sessionId` to `usePreviewSourceState`, `SecureFilePreview`, and `useFileEdit`.
- Register `mayDiscard` with `registerDiscardGuard(tabId, mayDiscard)`.
- Gate file search with `canSearchFile && active`.
- Set `document.body.dataset.searchSurface = 'file'` only when `active`.
- Replace the close button action with `onClose`.
- Replace secure preview `onOpenFile` with the prop callback.
- Replace external-window logic with `onOpenExternal` and do not clear the Tab.
- Keep the component mounted when `active` is false; the parent controls visibility.

- [ ] **Step 4: Preserve dirty buffers for external changes in both preview modes**

Update `useFileEdit.handleExternalChange` so it no longer returns early when `secureMode` is false:

```ts
const handleExternalChange = useCallback(async () => {
  if (saveInFlight.current) return;
  const sequence = ++externalSequence.current;
  const generation = editorGeneration.current;
  const targetPath = filePath;
  const targetSession = sessionId;
  const current = () => sequence === externalSequence.current
    && generation === editorGeneration.current
    && targetPath === filePathRef.current
    && targetSession === sessionIdRef.current;
  try {
    const result = await fetchContent(largeEditApprovedRef.current, false, current);
    if (!current()) return;
    if (secureMode && result.version === versionRef.current) return;
    if (editContentRef.current !== editOriginalRef.current) {
      setConflictVersion(result.version ?? null);
      return;
    }
    versionRef.current = result.version;
    editOriginalRef.current = result.content;
    editContentRef.current = result.content;
    setEditContent(result.content);
    setDirty(false);
    setConflictVersion(undefined);
  } catch {
    if (current()) setConflictVersion(null);
  }
}, [secureMode, fetchContent, filePath, sessionId]);
```

In `PreviewPanel`, call `handleExternalChange()` whenever a watcher fires while `editMode`, regardless of `UNIFIED_PREVIEW`.

- [ ] **Step 5: Run preview tests and typecheck**

Run:

```bash
npm run test:unit -- --test-name-pattern="PreviewPanel"
npm run test:unit -- --test-name-pattern="external change"
npm run typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/components/layout/panels/PreviewPanel.tsx src/hooks/useFileEdit.ts src/__tests__/unit/preview-tab-scope.test.ts src/__tests__/unit/file-edit-external-change.test.ts
git commit -m "refactor(preview): 将预览状态改为 Tab 级"
```

### Task 4: Scope file-tree actions to each file Tab

**Files:**

- Create: `src/lib/file-tree-events.ts`
- Modify: `src/components/project/FileTree.tsx`
- Modify: `src/components/project/DirectoryGroupContent.tsx`
- Test: `src/__tests__/unit/file-tree-events.test.ts`

**Interfaces:**

- Produces:

```ts
export type FileTreeEventScope = 'all' | 'instance';

export function shouldHandleFileTreeEvent(
  event: Event,
  instanceId: string,
  scope: FileTreeEventScope,
): boolean;
```

- [ ] **Step 1: Write failing event-scope tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldHandleFileTreeEvent } from '../../lib/file-tree-events';

test('plain refresh events refresh every tree', () => {
  assert.equal(shouldHandleFileTreeEvent(new Event('refresh-file-tree'), 'one', 'all'), true);
});

test('instance collapse events only affect the matching tree', () => {
  const event = new CustomEvent('collapse-file-tree', { detail: { instanceId: 'one' } });
  assert.equal(shouldHandleFileTreeEvent(event, 'one', 'instance'), true);
  assert.equal(shouldHandleFileTreeEvent(event, 'two', 'instance'), false);
});
```

- [ ] **Step 2: Run tests and verify they fail**

Run: `npm run test:unit -- --test-name-pattern="file-tree event"`
Expected: FAIL because the helper does not exist.

- [ ] **Step 3: Implement instance-aware tree events**

Create `src/lib/file-tree-events.ts`:

```ts
export type FileTreeEventScope = 'all' | 'instance';

export function shouldHandleFileTreeEvent(event: Event, instanceId: string, scope: FileTreeEventScope): boolean {
  if (scope === 'all') return true;
  const detail = (event as CustomEvent<{ instanceId?: unknown }>).detail;
  return detail?.instanceId === instanceId;
}
```

Update `FileTree`:

- Add `instanceId: string` to `FileTreeProps`.
- Pass `instanceId` to `DirectoryGroupHeader`.
- Dispatch `new CustomEvent('collapse-file-tree', { detail: { instanceId } })`.
- Dispatch `new CustomEvent('refresh-file-tree', { detail: { instanceId } })`.

Update `DirectoryGroupContent`:

- Add `instanceId: string`.
- Keep the existing global `refresh-file-tree` listener for plain events emitted by `ChatView` and the stream manager.
- Add a second refresh listener for instance-scoped events.
- Change the collapse listener to ignore events whose `detail.instanceId` does not match.
- Use `shouldHandleFileTreeEvent` in both listeners.

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm run test:unit -- --test-name-pattern="file-tree event"
npm run typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/file-tree-events.ts src/components/project/FileTree.tsx src/components/project/DirectoryGroupContent.tsx src/__tests__/unit/file-tree-events.test.ts
git commit -m "fix(files): 隔离多文件 Tab 的树操作"
```

### Task 5: Build the workspace shell, Tab bar, launcher, and browser Tab

**Files:**

- Create: `src/components/workspace/WorkspaceTabBar.tsx`
- Create: `src/components/workspace/WorkspaceLauncher.tsx`
- Create: `src/components/workspace/BrowserWorkspaceTab.tsx`
- Create: `src/components/workspace/RightWorkspacePanel.tsx`
- Test: `src/__tests__/unit/workspace-ui.test.ts`

**Interfaces:**

- Consumes: `RightWorkspaceController`, `WorkspaceTab`, `useTerminalCapabilities`.
- Produces:

```ts
export function RightWorkspacePanel(): JSX.Element;
export function WorkspaceTabBar(props: { controller: RightWorkspaceController }): JSX.Element;
export function WorkspaceLauncher(props: { controller: RightWorkspaceController; terminalAvailable: boolean }): JSX.Element;
export function BrowserWorkspaceTab(): JSX.Element;
```

- [ ] **Step 1: Write failing UI tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { WorkspaceTabBar } from '../../components/workspace/WorkspaceTabBar';
import { initialState } from '../../lib/workspace/reducer';

test('Tab bar exposes tab semantics and closes only the requested Tab', async () => {
  const calls: string[] = [];
  const controller = {
    state: {
      ...initialState,
      open: true,
      tabs: [{ id: 'one', kind: 'browser', title: 'browser:1', state: {} }],
      activeTabId: 'one',
    },
    activateTab: id => calls.push(`activate:${id}`),
    requestCloseTab: id => { calls.push(`close:${id}`); return true; },
  } as unknown as Parameters<typeof WorkspaceTabBar>[0]['controller'];
  let root!: ReturnType<typeof create>;
  await act(async () => { root = create(createElement(WorkspaceTabBar, { controller })); });
  const tablist = root.root.findByProps({ role: 'tablist' });
  assert.ok(tablist);
  const close = root.root.findByProps({ 'aria-label': '关闭 浏览器 1' });
  await act(async () => close.props.onClick({ stopPropagation() {} }));
  assert.deepEqual(calls, ['close:one']);
  await act(async () => root.unmount());
});
```

- [ ] **Step 2: Run tests and verify they fail**

Run: `npm run test:unit -- --test-name-pattern="Tab bar"`
Expected: FAIL because the workspace components do not exist.

- [ ] **Step 3: Implement the workspace shell**

Create `WorkspaceTabBar` with:

- `role="tablist"`.
- One `role="tab"` element per Tab.
- `aria-selected`, `aria-controls`, and `id`.
- Left/Right/Home/End keyboard handling.
- Uses `workspaceTabLabel` with translated file, browser, terminal, and diff labels; persisted titles remain locale-neutral.
- A separate close button with `aria-label={t('workspace.closeTab', { title })}`.
- `+`, fullscreen/restore, and collapse controls.

Create `WorkspaceLauncher` with:

- Three semantic buttons for file, browser, and terminal.
- Terminal rendered only when `terminalAvailable` is true.
- Each button calls `controller.createTab(kind)`.

Create `BrowserWorkspaceTab` with the approved empty-state copy and no remote URL loading.

Create `RightWorkspacePanel` with:

- A top row for `WorkspaceTabBar`.
- A content row that renders every Tab in a hidden container when inactive.
- The launcher when `tabs.length === 0`.
- Shared panels when the active Tab is a file.
- `WindowControls` at the far right while open.
- Width logic:
  - `normalWidth = controller.state.width`.
  - `maxWidth = viewportWidth - actualLeftSidebarWidth - 320 - 24`.
  - If `maxWidth < 320`, use a fixed overlay with `maxWidth: calc(100vw - 24px)`.
  - Fullscreen uses `maxWidth` without changing `controller.state.width`.
- A resize handle that updates `controller.setWidth`.

- [ ] **Step 4: Run UI tests and typecheck**

Run:

```bash
npm run test:unit -- --test-name-pattern="Tab bar"
npm run typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/workspace src/__tests__/unit/workspace-ui.test.ts
git commit -m "feat(workspace): 构建 Tag 栏与空白启动面板"
```

### Task 6: Implement file Tabs, shared Git/Todo, and replace the old right panel

**Files:**

- Create: `src/components/workspace/FileWorkspaceTab.tsx`
- Create: `src/components/workspace/WorkspaceSharedPanels.tsx`
- Modify: `src/components/chat/SessionGitPanel.tsx`
- Modify: `src/components/chat/ChatSessionShell.tsx`
- Delete: `src/components/chat/ChatFilePanel.tsx`
- Test: `src/__tests__/unit/file-workspace-tab.test.ts`
- Test: `src/__tests__/e2e/right-workspace.spec.ts`

**Interfaces:**

- Consumes: `WorkspaceTab`, `FileTabPreviewProps`, `RightWorkspaceController`.
- Produces:

```ts
export function FileWorkspaceTab(props: {
  tab: Extract<WorkspaceTab, { kind: 'file' }>;
  controller: RightWorkspaceController;
  active: boolean;
  maxWidth: number;
}): JSX.Element;

export interface SessionGitPanelProps {
  currentPath: string | null;
  mode: FilePreviewMode;
  revision: string | null;
  onOpenFile: (path: string, mode: 'diff', revision?: string | null) => boolean;
}
```

- [ ] **Step 1: Write failing file Tab tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('src/components/workspace/FileWorkspaceTab.tsx', 'utf8');

test('file Tab passes its own identity and preview state to PreviewPanel', () => {
  assert.match(source, /tabId=\{tab\.id\}/);
  assert.match(source, /filePath=\{tab\.state\.currentPath\}/);
  assert.match(source, /mode=\{tab\.state\.mode\}/);
  assert.match(source, /revision=\{tab\.state\.revision\}/);
  assert.match(source, /instanceId=\{tab\.id\}/);
});

test('file tree selection calls selectFile for the current Tab only', () => {
  assert.match(source, /controller\.selectFile\(tab\.id/);
  assert.doesNotMatch(source, /setPreviewFile/);
});
```

- [ ] **Step 2: Run tests and verify they fail**

Run: `npm run test:unit -- --test-name-pattern="file Tab"`
Expected: FAIL because `FileWorkspaceTab` does not exist.

- [ ] **Step 3: Implement FileWorkspaceTab**

`FileWorkspaceTab` must:

- Render `FileTree` with `instanceId={tab.id}` when `treeVisible` is true.
- Call `controller.selectFile(tab.id, path)` on file selection.
- Call `controller.setTreeVisible(tab.id, false)` after selection when the tree is in narrow overlay mode.
- Render `PreviewPanel` with all Tab-scoped props.
- Pass `active` to `PreviewPanel`.
- Keep the component mounted when inactive.
- Use session-level `fileTreeWidth` and `previewWidth` from controller state.
- Switch the tree to an internal overlay when workspace width is below `560px`.

- [ ] **Step 4: Refactor Git panel and add shared panels**

Update `SessionGitPanel` to accept `SessionGitPanelProps` instead of reading global preview state.

- `handleFileClick` calls `onOpenFile(absPath, 'diff')`.
- `handleCommitFileClick` calls `onOpenFile(absPath, 'diff', commit.hash)`.
- The same-diff toggle compares `currentPath`, `mode`, and `revision` from props.

Create `WorkspaceSharedPanels`:

```tsx
export function WorkspaceSharedPanels({ controller }: { controller: RightWorkspaceController }) {
  const active = controller.state.tabs.find(tab => tab.id === controller.state.activeTabId);
  if (!active || active.kind !== 'file') return null;
  return (
    <div className="shrink-0 border-t border-border/40">
      <SessionGitPanel
        currentPath={active.state.currentPath}
        mode={active.state.mode}
        revision={active.state.revision}
        onOpenFile={(path, mode, revision = null) => controller.selectFile(active.id, path, mode, revision)}
      />
      <SessionTodoPanel />
    </div>
  );
}
```

- [ ] **Step 5: Replace ChatSessionShell right-side layout**

Update `ChatSessionShell` to:

- Keep the existing two-column, two-row grid.
- Render `RightWorkspacePanel` in column 2, rows 1 and 2.
- Remove `ChatFilePanel`, direct `PreviewPanel`, `FileTree`, `SessionGitPanel`, `SessionTodoPanel`, and all `fileTreeOverlay*` logic.
- Remove `file-tree-resized` and old width storage handling.
- Return `children` unchanged when not on a session route.

Delete `src/components/chat/ChatFilePanel.tsx`.

- [ ] **Step 6: Add end-to-end file workspace coverage**

Create `src/__tests__/e2e/right-workspace.spec.ts` with a suite tagged `@workspace` and tests that:

1. Open the workspace with `⌘T` and see the launcher.
2. Create a file Tab and see the file tree.
3. Click two files and assert the Tab count stays at one.
4. Use `+` to create a second file Tab and assert both Tabs exist.
5. Collapse the tree in one Tab and assert the other Tab keeps its tree state.
6. Open Git diff and assert the Tab title contains `diff`.
7. Verify Git/Todo are visible only for the active file Tab.

- [ ] **Step 7: Run tests and typecheck**

Run:

```bash
npm run test:unit -- --test-name-pattern="file Tab"
npm run typecheck
npx playwright test src/__tests__/e2e/right-workspace.spec.ts --grep "@workspace"
```

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/components/workspace/FileWorkspaceTab.tsx src/components/workspace/WorkspaceSharedPanels.tsx src/components/chat/SessionGitPanel.tsx src/components/chat/ChatSessionShell.tsx src/components/chat/ChatFilePanel.tsx src/__tests__/unit/file-workspace-tab.test.ts src/__tests__/e2e/right-workspace.spec.ts
git commit -m "feat(workspace): 接入文件 Tag 与共享 Git 面板"
```

### Task 7: Add the terminal Tab using the PTY foundation

**Files:**

- Create: `src/components/workspace/TerminalWorkspaceTab.tsx`
- Modify: `src/components/workspace/RightWorkspacePanel.tsx`
- Test: `src/__tests__/unit/terminal-workspace-tab.test.ts`

**Interfaces:**

- Consumes: `useTerminal`, `TerminalInstance`, `RightWorkspaceController`.
- Produces:

```ts
export function TerminalWorkspaceTab(props: {
  tab: Extract<WorkspaceTab, { kind: 'terminal' }>;
  active: boolean;
  workspaceOpen: boolean;
  cwd: string;
  sessionId: string;
}): JSX.Element;
```

- [ ] **Step 1: Write failing terminal Tab tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('src/components/workspace/TerminalWorkspaceTab.tsx', 'utf8');

test('terminal Tab creates only while the workspace and Tab are active', () => {
  assert.match(source, /active=\{active && workspaceOpen\}/);
  assert.match(source, /useTerminal\(\{/);
  assert.match(source, /tabId: tab\.id/);
});

test('terminal Tab renders the unavailable state without creating a process', () => {
  assert.match(source, /terminal\.available/);
  assert.match(source, /terminal\.notAvailable/);
});
```

- [ ] **Step 2: Run tests and verify they fail**

Run: `npm run test:unit -- --test-name-pattern="terminal Tab"`
Expected: FAIL because the component does not exist.

- [ ] **Step 3: Implement TerminalWorkspaceTab**

The component must:

- Call `useTerminal({ tabId: tab.id, sessionId, cwd, active: active && workspaceOpen })`.
- Render `TerminalInstance` with the same active value.
- Keep the component mounted while inactive.
- Show `terminal.notAvailable` when `!terminal.isElectron || !terminal.available`.
- Show a retry action when `terminal.error` is set.
- Rely on hook unmount to kill the PTY when the Tab closes.

Update `RightWorkspacePanel` to render this component for `terminal` Tabs.

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm run test:unit -- --test-name-pattern="terminal Tab"
npm run typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/workspace/TerminalWorkspaceTab.tsx src/components/workspace/RightWorkspacePanel.tsx src/__tests__/unit/terminal-workspace-tab.test.ts
git commit -m "feat(workspace): 接入独立终端 Tag"
```

### Task 8: Migrate toolbar, memory, shortcuts, and remove legacy preview state

**Files:**

- Modify: `src/components/layout/AppShell.tsx`
- Modify: `src/components/chat/ChatToolbar.tsx`
- Modify: `src/hooks/usePanel.ts`
- Modify: `src/__tests__/fixtures/rollback-pending-navigation.tsx`
- Modify: `src/__tests__/fixtures/pending-input-navigation.tsx`
- Modify: `src/__tests__/fixtures/session-input-continuity.tsx`
- Modify: `src/__tests__/fixtures/session-tree-navigation.tsx`
- Test: `src/__tests__/unit/workspace-toolbar.test.ts`
- Test: `src/__tests__/unit/workspace-memory.test.ts`

**Interfaces:**

- Consumes: `RightWorkspaceController`.
- Produces: `openWorkspaceMemoryFile(memoryPath: string): void` behavior in the toolbar.

- [ ] **Step 1: Write failing toolbar and memory tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const toolbar = readFileSync('src/components/chat/ChatToolbar.tsx', 'utf8');
const shell = readFileSync('src/components/layout/AppShell.tsx', 'utf8');

test('workspace shortcut toggles the new controller', () => {
  assert.match(shell, /rightWorkspace\.toggleWorkspace\(\)/);
  assert.doesNotMatch(shell, /setFileTreeOpen\(!fileTreeOpen\)/);
});

test('toolbar no longer uses hover overlay or global preview state', () => {
  assert.doesNotMatch(toolbar, /fileTreeOverlayVisible/);
  assert.doesNotMatch(toolbar, /setPreviewFile/);
  assert.match(toolbar, /normalizeWorkspacePath/);
  assert.match(toolbar, /rightWorkspace\.createTab\('file'/);
});
```

- [ ] **Step 2: Run tests and verify they fail**

Run: `npm run test:unit -- --test-name-pattern="workspace toolbar"`
Expected: FAIL because the toolbar and AppShell still use legacy state.

- [ ] **Step 3: Remove legacy preview and file-tree state from AppShell and context**

Remove from `PanelContextValue`:

```ts
fileTreeOpen
setFileTreeOpen
previewOpen
setPreviewOpen
previewFile
previewMode
previewRevision
setPreviewFile
setPreviewDiscardGuard
maxPreviewWidth
setMaxPreviewWidth
fileTreeOverlayVisible
setFileTreeOverlayVisible
fileTreeOverlayLocked
setFileTreeOverlayLocked
```

Keep `confirmPreviewNavigation`, but implement it with `rightWorkspace.confirmNavigation`.

Remove the corresponding state, refs, effects, and localStorage keys from `AppShell`.

Change the `⌘T` handler to:

```ts
rightWorkspace.toggleWorkspace();
```

Update all four context fixtures to the new shape.

- [ ] **Step 4: Migrate ChatToolbar**

Update `ChatToolbar` to:

- Read `rightWorkspace` from `usePanel`.
- Replace the file-tree button with a workspace toggle button.
- Remove both `onMouseEnter` overlay handlers.
- Compute memory-open state by searching file Tabs with normalized `currentPath`.
- Implement memory opening:
  1. Fetch `/api/memory/projection`.
  2. Normalize `data.workspacePath`.
  3. Find a file Tab whose normalized `currentPath` matches.
  4. Activate it if found.
  5. Otherwise call `rightWorkspace.createTab('file', { file: { currentPath: data.workspacePath } })`.
  6. Call `rightWorkspace.openWorkspace()`.
- Render search and memory controls after the title area when the workspace is open.
- Render them in the right action area when the workspace is closed.
- Hide `WindowControls` in `ChatToolbar` while the workspace is open because `RightWorkspacePanel` renders them.

- [ ] **Step 5: Remove obsolete components and run tests**

Delete any remaining imports or files for `ChatFilePanel` and the old overlay.

Run:

```bash
npm run test:unit -- --test-name-pattern="workspace toolbar"
npm run test:unit -- --test-name-pattern="workspace memory"
npm run typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/components/layout/AppShell.tsx src/components/chat/ChatToolbar.tsx src/hooks/usePanel.ts src/__tests__/fixtures src/__tests__/unit/workspace-toolbar.test.ts src/__tests__/unit/workspace-memory.test.ts
git commit -m "refactor(workspace): 迁移工具栏与记忆入口"
```

### Task 9: Finish i18n, accessibility, responsive behavior, and regression coverage

**Files:**

- Modify: `src/i18n/en.ts`
- Modify: `src/i18n/zh.ts`
- Modify: `src/components/workspace/RightWorkspacePanel.tsx`
- Modify: `src/components/workspace/WorkspaceTabBar.tsx`
- Modify: `src/components/workspace/WorkspaceLauncher.tsx`
- Modify: `src/components/workspace/BrowserWorkspaceTab.tsx`
- Test: `src/__tests__/e2e/right-workspace.spec.ts`
- Test: `src/__tests__/unit/workspace-a11y.test.ts`

**Interfaces:**

- Consumes: all workspace components.
- Produces: complete i18n keys and accessible interaction coverage.

- [ ] **Step 1: Add failing i18n and accessibility tests**

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const en = readFileSync('src/i18n/en.ts', 'utf8');
const zh = readFileSync('src/i18n/zh.ts', 'utf8');

test('workspace copy exists in English and Chinese', () => {
  for (const key of ['workspace.title', 'workspace.newTab', 'workspace.browser', 'workspace.terminal', 'workspace.closeTab', 'workspace.fullscreen', 'workspace.restore', 'workspace.launcherHint']) {
    assert.match(en, new RegExp(`'${key.replace('.', '\\.')}'`));
    assert.match(zh, new RegExp(`'${key.replace('.', '\\.')}'`));
  }
});

test('workspace Tab bar supports keyboard navigation and accessible names', () => {
  const source = readFileSync('src/components/workspace/WorkspaceTabBar.tsx', 'utf8');
  assert.match(source, /ArrowRight/);
  assert.match(source, /ArrowLeft/);
  assert.match(source, /Home/);
  assert.match(source, /End/);
  assert.match(source, /aria-label/);
});
```

- [ ] **Step 2: Run tests and verify they fail**

Run: `npm run test:unit -- --test-name-pattern="workspace copy"`
Expected: FAIL because the new keys and keyboard handlers are incomplete.

- [ ] **Step 3: Add i18n keys**

Add at least these keys to both `en.ts` and `zh.ts`:

```ts
'workspace.title': 'Right Workspace',
'workspace.newTab': 'New Tab',
'workspace.files': 'Files',
'workspace.browser': 'Browser',
'workspace.browserNumbered': 'Browser {n}',
'workspace.terminal': 'Terminal',
'workspace.terminalNumbered': 'Terminal {n}',
'workspace.diffTitle': '{name} (diff)',
'workspace.launcherHint': 'Choose a workspace to open',
'workspace.browserEmptyTitle': 'New Tab',
'workspace.browserEmptyDescription': 'Browser preview and Agent-assisted browsing will be available in a future version.',
'workspace.closeTab': 'Close {title}',
'workspace.fullscreen': 'Fullscreen',
'workspace.restore': 'Restore',
'workspace.collapse': 'Collapse workspace',
'workspace.fileUnavailable': 'This file is unavailable',
'workspace.terminalUnavailable': 'Terminal is unavailable',
```

Use the approved Chinese equivalents in `zh.ts`.

- [ ] **Step 4: Complete accessibility and responsive behavior**

Ensure:

- Inactive Tab panels use `hidden` and `aria-hidden="true"`.
- Inactive Tab panels are not focusable.
- Tab focus moves to the newly activated Tab after keyboard navigation.
- Closing the active Tab moves focus to the new active Tab.
- The launcher uses buttons with visible labels and descriptions.
- Fullscreen/restore and collapse controls have translated accessible names.
- Narrow workspace widths use the internal file-tree overlay.
- The outer workspace uses an overlay when the conversation cannot keep its `320px` minimum.

- [ ] **Step 5: Expand end-to-end coverage**

Add tests for:

- Default closed state and `⌘T` launcher.
- Closing the last Tab closes the workspace and the toolbar switch reopens the launcher.
- Multiple browser and terminal Tabs can coexist.
- Inactive dirty file Tab survives Tab switches.
- `⌘F` opens search only in the active file Tab.
- Memory activates an existing memory Tab without creating a duplicate.
- External preview preserves the current file Tab.
- Same-path Tabs preserve independent dirty state.
- Workspace snapshot restores after reload.
- Corrupt snapshot falls back to the closed launcher state.
- Terminal entry is hidden when capability is unavailable.
- Collapsing the workspace does not kill an existing terminal.

- [ ] **Step 6: Run the full verification gate**

Run:

```bash
npm run typecheck
npm run test:unit
npm run lint
npx playwright test src/__tests__/e2e/right-workspace.spec.ts
npm run test:terminal-native
npm run electron:compile
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/i18n/en.ts src/i18n/zh.ts src/components/workspace src/__tests__/e2e/right-workspace.spec.ts src/__tests__/unit/workspace-a11y.test.ts
git commit -m "feat(workspace): 完善无障碍与多 Tag 回归测试"
```

---

## Completion Gate

- The right workspace is the only session side panel.
- File, browser, and terminal Tabs are peers and can coexist.
- All Tabs remain mounted while inactive.
- File Tabs have independent preview, edit, dirty guard, diff, tree, and search state.
- Git/Todo are shared and visible only for file Tabs.
- Memory is normalized and deduplicated.
- External preview never clears the current Tab.
- Workspace snapshots are versioned, validated, and cleaned up correctly.
- Terminal Tabs use the real PTY + xterm foundation and do not create while hidden.
- Legacy preview, file-tree overlay, and terminal drawer state are removed.
- `npm run typecheck`, `npm run test:unit`, `npm run lint`, workspace Playwright tests, terminal native tests, and Electron compile all pass.
