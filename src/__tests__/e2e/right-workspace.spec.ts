import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForPageReady } from '../helpers';
import type { BrowserEvent, WorkspaceBrowserAPI } from '../../lib/workspace/browser-api';
import { WORKSPACE_LIMITS, type WorkspaceSnapshot, type WorkspaceTab } from '../../lib/workspace/types';

const SESSION_ID = 'test-session';
const WORKSPACE_KEY = `zerone:right-workspace:${SESSION_ID}`;
const MEMORY_PATH = '/repo/.zerone/memories/.workspaces/abc.md';

interface TerminalMock {
  created: string[];
  killed: string[];
  writes: Array<{ id: string; data: string }>;
  previews: unknown[][];
}

interface SeedOptions {
  sessionTitle?: string;
  platform?: 'darwin' | 'win32' | 'linux';
  width?: number;
  fileTreeWidth?: number;
  open?: boolean;
  tabs?: WorkspaceTab[];
  activeTabId?: string | null;
  terminalAvailable?: boolean;
  gitRepo?: boolean;
  gitPaths?: string[];
  gitProbeReady?: Promise<void>;
  gitStatusError?: () => number | undefined;
  rawSnapshot?: string;
}

async function seedWorkspace(page: Page, options: SeedOptions = {}) {
  const open = options.open ?? true;
  const tabs = options.tabs ?? [];
  const snapshot: WorkspaceSnapshot = {
    version: 1,
    open,
    tabs,
    activeTabId: options.activeTabId === undefined ? (tabs[0]?.id ?? null) : options.activeTabId,
    width: options.width ?? 640,
    fileTreeWidth: options.fileTreeWidth ?? WORKSPACE_LIMITS.defaultFileTreeWidth,
  };
  await page.addInitScript(({ key, snapshot, rawSnapshot, terminalAvailable, platform }) => {
    if (localStorage.getItem(key) === null) {
      localStorage.setItem(key, rawSnapshot ?? JSON.stringify(snapshot));
    }
    const browserWindow = window as unknown as {
      electronAPI?: Record<string, unknown>;
      __terminalMock?: TerminalMock;
    };
    const mock: TerminalMock = { created: [], killed: [], writes: [], previews: [] };
    browserWindow.__terminalMock = mock;
    browserWindow.electronAPI = {
      versions: { platform },
      terminal: {
        getCapabilities: async () => ({ available: terminalAvailable }),
        create: async ({ id }: { id: string }) => { mock.created.push(id); },
        onData: () => () => {},
        onExit: () => () => {},
        write: (id: string, data: string) => { mock.writes.push({ id, data }); },
        resize: async () => {},
        kill: async (id: string) => { mock.killed.push(id); },
      },
      preview: {
        open: (...args: unknown[]) => { mock.previews.push(args); },
      },
    };
  }, {
    key: WORKSPACE_KEY,
    snapshot,
    rawSnapshot: options.rawSnapshot,
    terminalAvailable: options.terminalAvailable ?? false,
    platform: options.platform ?? 'linux',
  });

  await page.route('**/api/settings/app', route => route.fulfill({
    json: { settings: { locale: 'en', show_todo_capsule: 'false' } },
  }));
  await page.route(`**/api/chat/sessions/${SESSION_ID}`, route => route.fulfill({
    json: {
      session: {
        id: SESSION_ID,
        title: options.sessionTitle ?? 'Workspace fixture',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
        model: '',
        model_selection_id: '',
        system_prompt: '',
        working_directory: '/repo',
        workspace_directory: '',
        sdk_session_id: '',
        project_name: 'repo',
        status: 'active',
        provider_name: '',
        provider_id: '',
        sdk_cwd: '/repo',
        runtime_status: 'idle',
      },
    },
  }));
  await page.route(`**/api/chat/sessions/${SESSION_ID}/messages?*`, route => route.fulfill({
    json: { messages: [], hasMore: false },
  }));
  await page.route(/\/api\/files\?/, route => route.fulfill({
    json: {
      root: '/repo',
      tree: [
        { name: 'alpha.txt', path: '/repo/alpha.txt', type: 'file' },
        { name: 'beta.txt', path: '/repo/beta.txt', type: 'file' },
      ],
    },
  }));
  await page.route('**/api/files/preview?*', route => {
    const path = new URL(route.request().url()).searchParams.get('path') ?? '';
    const content = path === MEMORY_PATH ? '# Workspace memory\n' : `Original ${path}\n`;
    return route.fulfill({
      json: { preview: { path, type: 'text', content, mimeType: 'text/plain', line_count: 1, language: 'typescript' } },
    });
  });
  await page.route('**/api/files/content?*', route => {
    const path = new URL(route.request().url()).searchParams.get('path') ?? '';
    return route.fulfill({ json: { content: path === MEMORY_PATH ? '# Workspace memory\n' : `Original ${path}\n` } });
  });
  await page.route('**/api/files/secure-preview?*', route => {
    const path = new URL(route.request().url()).searchParams.get('path') ?? '';
    const content = path === MEMORY_PATH ? '# Workspace memory\n' : `Original ${path}\n`;
    return route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/plain',
        'x-file-version': 'a'.repeat(64),
        'x-file-editable': '1',
        'x-file-language': 'typescript',
      },
      body: content,
    });
  });
  await page.route('**/api/files/write', route => route.fulfill({ json: { success: true } }));
  await page.route('**/api/files/secure-preview-save?*', route => route.fulfill({
    json: { version: 'b'.repeat(64) },
  }));
  await page.route('**/api/memory/projection?*', route => route.fulfill({
    json: { workspacePath: MEMORY_PATH },
  }));
  const gitPaths = options.gitPaths ?? ['alpha.txt'];
  await page.route('**/api/git/status?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    const isRepo = params.get('dir') === '/repo' && options.gitRepo !== false;
    if (params.get('probe') === '1') await options.gitProbeReady;
    const status = options.gitStatusError?.();
    if (status) return route.fulfill({ status, json: { error: 'Git unavailable' } });
    if (!isRepo || params.get('probe') === '1') return route.fulfill({ json: { isRepo } });
    return route.fulfill({
      json: {
        isRepo,
        branch: 'main',
        localBranches: ['main'],
        detached: false,
        dirty: true,
        changedFiles: gitPaths.map(path => ({ path, status: 'M', additions: 1, deletions: 1 })),
        ahead: 0,
        behind: 0,
        hasUpstream: true,
        recentCommits: [{
          hash: 'abc1234', subject: 'Update alpha', author: 'Alex',
          committedAt: '2026-01-01T12:30:00Z', tags: ['v1.0', 'stable'],
        }],
      },
    });
  });
  await page.route('**/api/git/commit-files?*', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('dir') !== '/repo' || params.get('hash') !== 'abc1234') return route.fulfill({ status: 404 });
    return route.fulfill({ json: { files: [{ path: 'alpha.txt', status: 'M', additions: 1, deletions: 1 }] } });
  });
  await page.route('**/api/git/diff?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const path = params.get('path');
    if (params.get('dir') !== '/repo' || !path || !gitPaths.includes(path)) return route.fulfill({ status: 404 });
    const commit = params.get('commit');
    if (commit !== null && commit !== 'abc1234') return route.fulfill({ status: 404 });
    const added = commit ? 'committed line' : 'working tree line';
    return route.fulfill({
      json: {
        path,
        status: 'M',
        diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${added}\n`,
        additions: 1,
        deletions: 1,
        binary: false,
        truncated: false,
      },
    });
  });
  await page.route('**/api/tasks?*', route => route.fulfill({
    json: {
      tasks: [{
        id: 'task-1',
        session_id: SESSION_ID,
        title: 'Fixture task',
        status: 'pending',
        description: null,
        source: 'sdk',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      }],
    },
  }));

  await page.goto(`/chat/${SESSION_ID}`);
  await waitForPageReady(page);
  if (open) await expect(page.locator(`aside[aria-label="Right Workspace"]`)).toBeVisible();
}

async function createTab(page: Page, kind: 'Files' | 'Diffs' | 'Browser' | 'Terminal') {
  const launcher = page.getByRole('button', { name: kind, exact: true });
  if (await launcher.isVisible().catch(() => false)) {
    await launcher.click();
  } else {
    await page.getByRole('button', { name: 'New Tab', exact: true }).click();
    await page.getByRole('menuitem', { name: kind, exact: true }).click();
  }
}

async function createFileTab(page: Page) {
  await createTab(page, 'Files');
  await expect(page.locator('[role="tabpanel"]:visible [data-file-tree]')).toBeVisible();
}

async function expectWorkspaceToggle(toggle: Locator, expanded: boolean) {
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', String(expanded));
  // Phosphor renders the secondary layer only for the duotone weight.
  await expect(toggle.locator('svg [opacity]')).toHaveCount(expanded ? 1 : 0);
  // Check the persistent state independently of the button's hover background.
  await toggle.page().mouse.move(0, 0);
  const transparent = 'rgba(0, 0, 0, 0)';
  if (expanded) await expect(toggle).not.toHaveCSS('background-color', transparent);
  else await expect(toggle).toHaveCSS('background-color', transparent);
}

async function enableTodoCapsule(page: Page, width = 696) {
  await page.evaluate(({ key, width }) => localStorage.setItem(key, JSON.stringify({
    version: 1,
    open: true,
    tabs: [],
    activeTabId: null,
    width,
    fileTreeWidth: 240,
  })), { key: WORKSPACE_KEY, width });
  await page.route('**/api/settings/app', route => route.fulfill({
    json: { settings: { locale: 'en', show_todo_capsule: 'true' } },
  }));
  await page.reload();
  await waitForPageReady(page);
}

function visiblePanel(page: Page): Locator {
  return page.locator('[role="tabpanel"]:visible');
}

async function expectGitTreeBesidePreview(panel: Locator) {
  const [bounds, preview, tree] = await Promise.all([
    panel.boundingBox(),
    panel.locator('[data-workspace-preview]').boundingBox(),
    panel.locator('[data-git-tree-column]').boundingBox(),
  ]);
  if (!bounds || !preview || !tree) throw new Error('Missing diffs pane or Git tree');
  expect(preview.width).toBeGreaterThan(0);
  expect(tree.width).toBeGreaterThan(0);
  expect(Math.abs(preview.x - bounds.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(preview.x + preview.width - tree.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(tree.x + tree.width - bounds.x - bounds.width)).toBeLessThanOrEqual(1);
  expect(Math.min(preview.height, tree.height)).toBeGreaterThan(bounds.height * 0.8);
}

async function sampleRestoreFade(page: Page) {
  return page.evaluate(async () => {
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Restore"]');
    const pane = document.querySelector<HTMLElement>('[data-conversation-pane]');
    if (!button || !pane) throw new Error('Restore control or conversation pane is missing');

    button.click();
    const samples: Array<{ elapsed: number; opacity: number; width: number }> = [];
    const start = performance.now();
    while (performance.now() - start < 450) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      samples.push({
        elapsed: performance.now() - start,
        opacity: Number(getComputedStyle(pane).opacity),
        width: pane.getBoundingClientRect().width,
      });
    }
    return samples;
  });
}

function expectFadeSamples(samples: Array<{ elapsed: number; opacity: number; width: number }>) {
  expect(samples[0].opacity).toBeLessThan(0.2);
  expect(samples[samples.length - 1].elapsed).toBeGreaterThanOrEqual(200);
  expect(samples[samples.length - 1].opacity).toBeGreaterThan(0.9);
  expect(samples.some(sample => sample.opacity > 0.1 && sample.opacity < 0.9)).toBe(true);
  for (let index = 1; index < samples.length; index += 1) {
    expect(samples[index].opacity).toBeGreaterThanOrEqual(samples[index - 1].opacity - 0.01);
  }
}

async function replaceEditorText(editor: Locator, text: string) {
  await editor.click();
  await editor.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await editor.press('Backspace');
  await editor.pressSequentially(text);
}

async function openSourceEditor(panel: Locator) {
  await panel.getByRole('button', { name: 'Source', exact: true }).click();
  await expect(panel.locator('.cm-content')).toBeVisible();
}

function fileTab(id: string, path: string): WorkspaceTab {
  return {
    id,
    kind: 'file',
    title: path.split(/[\\/]/).pop() || 'file',
    state: { currentPath: path, mode: 'file', revision: null, treeVisible: false },
  };
}

function browserTab(id: string, title: string): WorkspaceTab {
  return { id, kind: 'browser', title, state: {} };
}

async function terminalMock(page: Page): Promise<TerminalMock> {
  return page.evaluate(() => (window as unknown as { __terminalMock: TerminalMock }).__terminalMock);
}

function savedCommitWorkspace(): SeedOptions {
  return {
    terminalAvailable: true,
    activeTabId: 'changes',
    tabs: [
      { id: 'term', kind: 'terminal', title: 'terminal:1', state: {} },
      {
        id: 'changes', kind: 'diffs', title: 'diffs',
        state: { currentPath: '/repo/alpha.txt', mode: 'diff', revision: 'abc1234', treeVisible: true },
      },
    ],
  };
}

test.describe('Right workspace @workspace', () => {
  test.beforeEach(async ({ page }) => {
    await seedWorkspace(page);
  });

  test('seeded open workspace shows the launcher', async ({ page }) => {
    await expect(page.getByRole('button', { name: 'Files', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Browser', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Files', exact: true })).toHaveCSS('cursor', 'pointer');
    await expect(page.getByRole('button', { name: 'Browser', exact: true })).toHaveCSS('cursor', 'pointer');
  });

  async function installBrowserMock(page: Page) {
    return page.evaluateHandle(() => {
      const listeners = new Set<(event: BrowserEvent) => void>();
      const emit = (event: BrowserEvent) => { for (const listen of listeners) listen(event); };
      const urls = new Map<string, string>();
      const api: WorkspaceBrowserAPI = {
        send(target, command) {
          const { dataset } = document.body;
          if (command.type === 'bounds' || command.type === 'hide') dataset.browserView = command.type;
          if (command.type !== 'mount' && command.type !== 'navigate' && command.type !== 'reload') return;
          const url = command.type === 'navigate' ? command.url
            : urls.get(target.tabId) ?? (command.type === 'mount' ? command.initialUrl : undefined);
          if (!url) return;
          urls.set(target.tabId, url);
          dataset.browserUrl = url;
          const error = command.type === 'navigate' && url.endsWith('/offline') ? 'load' : null;
          emit({
            ...target, type: 'state',
            page: { url, title: new URL(url).hostname, loading: false, muted: true, zoom: 100, error, canGoBack: false, canGoForward: false },
          });
        },
        onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        clearSession() {},
        capture: async () => null,
      };
      window.electronAPI!.browser = api;
      return emit;
    });
  }

  test('browser validates addresses, covers the native view for menus and restores it after an error', async ({ page }) => {
    await installBrowserMock(page);
    await createTab(page, 'Browser');
    const address = page.getByRole('textbox', { name: 'Address', exact: true });
    const body = page.locator('body');
    await expect(address).toBeFocused();
    await address.fill('file:///private/no');
    await address.press('Enter');
    await expect(page.getByText('Enter a valid HTTP or HTTPS address')).toBeVisible();
    await expect(body).not.toHaveAttribute('data-browser-url');
    await address.fill('localhost:8099/offline');
    await address.press('Enter');
    await expect(body).toHaveAttribute('data-browser-url', 'http://localhost:8099/offline');
    await expect(page.getByRole('alert', { name: 'Could not open page' })).toBeVisible();
    await expect(body).toHaveAttribute('data-browser-view', 'hide');
    await page.getByRole('button', { name: 'Reload page' }).click();
    await expect(body).toHaveAttribute('data-browser-view', 'bounds');
    await expect(address).toHaveValue('http://localhost:8099/offline');
    await address.fill('unsaved draft');
    await address.press('Escape');
    await expect(address).toHaveValue('http://localhost:8099/offline');
    await page.locator('[data-browser-tab]').getByRole('button', { name: 'More actions', exact: true }).click();
    await expect(body).toHaveAttribute('data-browser-view', 'hide');
    await expect(page.getByRole('button', { name: 'Unmute', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(body).toHaveAttribute('data-browser-view', 'bounds');
    await page.getByRole('button', { name: 'New Tab', exact: true }).click();
    await expect(body).toHaveAttribute('data-browser-view', 'hide');
    await page.keyboard.press('Escape');
    await expect(body).toHaveAttribute('data-browser-view', 'bounds');
    await page.getByRole('button', { name: 'Collapse workspace', exact: true }).click();
    await expect(body).toHaveAttribute('data-browser-view', 'hide');
    expect(await page.evaluate(key => localStorage.getItem(key), WORKSPACE_KEY)).not.toContain('8099');
    await page.getByRole('button', { name: 'Right Workspace', exact: true }).click();
    await expect(body).toHaveAttribute('data-browser-view', 'bounds');
    await page.keyboard.press('Control+b');
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect.poll(async () => (await page.locator('[data-browser-tab]').boundingBox())?.x).toBeLessThan(10);
    await page.mouse.move(4, 200);
    await expect(body).toHaveAttribute('data-browser-view', 'hide');
    await page.mouse.move(480, 200);
    await expect(body).toHaveAttribute('data-browser-view', 'bounds');
    await address.focus();
    await address.press('Control+w');
    await expect(page.locator('[data-browser-tab]')).toHaveCount(0);
  });

  test('browser links open a new active Tab without confirmation and ignore stale requests', async ({ page }) => {
    const bridge = await installBrowserMock(page);
    await createTab(page, 'Browser');
    const address = page.getByRole('textbox', { name: 'Address', exact: true });
    const tabs = page.getByRole('tab');
    const active = page.getByRole('tab', { selected: true });
    const source = 'https://source.example/search?q=demo';
    await address.fill(source);
    await address.press('Enter');
    await expect(active).toHaveText('source.example');
    const activeId = () => active.evaluate(tab => tab.id.replace(/^workspace-tab-/, ''));
    const openTab = (tabId: string, url: string, sessionId = SESSION_ID) =>
      bridge.evaluate((emit, event) => emit(event), { type: 'openTab' as const, sessionId, tabId, url });

    const sourceId = await activeId();
    await openTab(sourceId, 'https://result.example/article');
    await expect(tabs).toHaveCount(2);
    await expect(active).toHaveText('result.example');
    await expect(address).toHaveValue('https://result.example/article');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open in new tab', exact: true })).toHaveCount(0);

    const resultId = await activeId();
    await openTab(sourceId, 'https://background.example/');
    await openTab(resultId, 'https://stale.example/', 'previous-session');
    await openTab(resultId, 'https://third.example/');
    await expect(active).toHaveText('third.example');
    await openTab(await activeId(), 'https://fourth.example/');
    await expect(active).toHaveText('fourth.example');
    await expect(tabs).toHaveText(['source.example', 'result.example', 'third.example', 'fourth.example']);
    for (let i = 5; i <= 8; i++) {
      await openTab(await activeId(), `https://page${i}.example/`);
      await expect(active).toHaveText(`page${i}.example`);
    }
    // Check before any click or focus on the tab that could scroll it into view.
    const close = active.getByRole('button', { name: /^Close / });
    await expect(active).toBeInViewport({ ratio: 0.99 });
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(active).not.toBeFocused();

    // Page titles can grow after the tab has already been activated.
    await address.focus();
    const title = 'A longer title for the eighth page';
    await bridge.evaluate((emit, event) => emit(event), {
      type: 'state' as const, sessionId: SESSION_ID, tabId: await activeId(),
      page: {
        url: 'https://page8.example/', title, loading: false, muted: true, zoom: 100,
        error: null, canGoBack: false, canGoForward: false,
      },
    });
    await expect(active).toHaveText(title);
    await expect(active).toBeInViewport({ ratio: 0.99 });
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(address).toBeFocused();
    await tabs.first().click();
    await expect(address).toHaveValue(source);
    expect(await page.evaluate(key => localStorage.getItem(key), WORKSPACE_KEY)).not.toContain('.example');
    await bridge.dispose();
  });

  test('background browser titles keep the active tab visible until the user scrolls away', async ({ page }) => {
    const bridge = await installBrowserMock(page);
    for (let i = 0; i < 8; i++) await createTab(page, 'Browser');
    const list = page.getByRole('tablist');
    const first = list.getByRole('tab').first();
    const last = list.getByRole('tab').last();
    const tabId = await first.evaluate(tab => tab.id.replace(/^workspace-tab-/, ''));
    const updateTitle = async (title: string) => {
      await bridge.evaluate((emit, event) => emit(event), {
        type: 'state' as const, sessionId: SESSION_ID, tabId,
        page: {
          url: 'https://background.example/', title, loading: false, muted: true, zoom: 100,
          error: null, canGoBack: false, canGoForward: false,
        },
      });
      await expect(first).toHaveText(title);
      // Wait for ResizeObserver delivery before asserting that the scroll position stayed put.
      return list.evaluate(async element => {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        return { offset: element.scrollLeft, width: element.scrollWidth };
      });
    };
    const longTitle = 'First background page with a long title';
    const initial = await updateTitle(longTitle);
    expect(initial.offset).toBeGreaterThan(0);
    await expect(last).toBeInViewport({ ratio: 0.99 });

    // Shrinking the strip clamps scrollLeft to the new right edge without user input.
    const clamped = await updateTitle('Short');
    expect(clamped.offset).toBeLessThan(initial.offset);
    await updateTitle(longTitle);
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await expect(last.getByRole('button', { name: /^Close / })).toBeInViewport({ ratio: 1 });

    await list.evaluate(element => { element.scrollLeft = 0; });
    await expect(first).toBeInViewport({ ratio: 0.99 });
    expect(await updateTitle('Updated background page with a long title')).toEqual({ ...initial, offset: 0 });
    const shorter = await updateTitle('Short');
    expect(shorter.width).toBeLessThan(initial.width);
    expect(shorter.offset).toBe(0);
    expect((await updateTitle(longTitle)).offset).toBe(0);
    await expect(last).toHaveAttribute('aria-selected', 'true');
    await expect(first).toBeInViewport({ ratio: 0.99 });

    // Widen the workspace so that only the short title makes all tabs fit.
    await page.setViewportSize({ width: 1800, height: 800 });
    const targetWidth = Math.round((initial.width + shorter.width) / 2);
    const delta = targetWidth - await list.evaluate(element => element.clientWidth);
    const handle = page.getByRole('separator', { name: 'Resize workspace' }).locator('.cursor-col-resize');
    const grip = await handle.boundingBox();
    if (!grip) throw new Error('Missing workspace resize handle');
    const x = grip.x + grip.width / 2;
    const y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - delta, y);
    await page.mouse.up();
    await expect.poll(() => list.evaluate(element => element.clientWidth)).toBe(targetWidth);
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await list.evaluate(element => { element.scrollLeft = 0; });
    await expect(first).toBeInViewport({ ratio: 0.99 });
    await updateTitle('Short');
    expect(await list.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect((await updateTitle(longTitle)).offset).toBe(0);
    await expect(first).toBeInViewport({ ratio: 0.99 });
    await bridge.dispose();
  });

  test('opens workspace memory from the launcher alongside Files and Browser', async ({ page }) => {
    const memory = page.getByRole('button', { name: 'Memory', exact: true });
    await expect(memory).toBeVisible();
    await memory.click();
    await expect(page.getByRole('tab')).toHaveCount(1);
    await expect(page.getByRole('tab', { selected: true })).toContainText('Memory');
    await expect(page.locator('[data-preview-actions]')).toHaveCount(0);
    await expect(page.locator('[data-file-tree]')).toHaveCount(0);
  });

  test('keeps the new Tab trigger active, uses pointer items, and closes on outside click', async ({ page }) => {
    await createFileTab(page);
    const plus = page.locator('aside[aria-label="Right Workspace"] button[aria-label="New Tab"]');
    await plus.click();
    await expect(plus).toHaveAttribute('aria-expanded', 'true');
    await expect(plus).toHaveClass(/bg-secondary/);
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Files', exact: true })).toHaveCSS('cursor', 'pointer');
    await expect(page.getByRole('menuitem', { name: 'Browser', exact: true })).toHaveCSS('cursor', 'pointer');

    await page.mouse.click(300, 300);
    await expect(page.getByRole('menu')).toBeHidden();
    await expect(plus).toHaveAttribute('aria-expanded', 'false');
    await expect(plus).not.toHaveClass(/bg-secondary/);
  });

  test('keeps the session toolbar in the first grid row', async ({ page }) => {
    const search = page.getByRole('button', { name: 'Search', exact: true });
    const input = page.locator('textarea[name="message"]');
    const [searchBox, inputBox] = await Promise.all([search.boundingBox(), input.boundingBox()]);
    expect(searchBox).not.toBeNull();
    expect(inputBox).not.toBeNull();
    expect(searchBox!.y).toBeLessThan(inputBox!.y);
  });

  test('keeps search and export to the left of the persistent workspace toggle', async ({ page }) => {
    await createFileTab(page);
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toHaveCSS('transition-property', /width/);
    const search = page.getByRole('button', { name: 'Search', exact: true });
    const exportButton = page.getByRole('button', { name: 'Export conversation', exact: true });
    const toolbarToggle = page.getByRole('button', { name: 'Right Workspace', exact: true });

    await expect(toolbarToggle).toBeHidden();
    const [searchBox, exportBox] = await Promise.all([
      search.boundingBox(),
      exportButton.boundingBox(),
    ]);
    expect(searchBox).not.toBeNull();
    expect(exportBox).not.toBeNull();
    expect(searchBox!.x).toBeLessThan(exportBox!.x);

    const collapse = page.getByRole('button', { name: 'Collapse workspace', exact: true });
    await expectWorkspaceToggle(collapse, true);
    await page.getByRole('button', { name: 'Hide file tree', exact: true }).click();
    await expectWorkspaceToggle(collapse, true);
    await collapse.click();
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toBeHidden();
    await expectWorkspaceToggle(toolbarToggle, false);
    const toggleBox = await toolbarToggle.boundingBox();
    expect(toggleBox).not.toBeNull();
    await expect.poll(async () => {
      const box = await exportButton.boundingBox();
      return box!.x + box!.width;
    }).toBeLessThanOrEqual(toggleBox!.x);
  });

  test('maximizes over the conversation and restores the normal layout', async ({ page }) => {
    await createFileTab(page);
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    const conversation = page.locator('textarea[name="message"]');
    const rect = () => workspace.evaluate(element => {
      const box = element.getBoundingClientRect();
      return { width: box.width, right: box.right };
    });
    const normalRect = await rect();

    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect(conversation).toBeHidden();
    await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
    await expect.poll(async () => (await rect()).width).toBeGreaterThan(normalRect.width + 100);
    const settledFullscreenRect = await rect();
    expect(Math.abs(settledFullscreenRect.right - normalRect.right)).toBeLessThanOrEqual(1);

    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(conversation).toBeVisible();
    await expect.poll(async () => (await rect()).width).toBeLessThanOrEqual(normalRect.width + 1);

    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await page.getByRole('button', { name: 'Collapse workspace', exact: true }).click();
    await expect(conversation).toBeVisible();
    await expect(workspace).toBeHidden();
  });

  test('starts fading CUI on the first restore frame in normal layout', async ({ page }) => {
    await createFileTab(page);
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    const normalWidth = (await workspace.boundingBox())!.width;
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect(page.locator('[data-conversation-pane]')).toBeHidden();
    await expect.poll(async () => (await workspace.boundingBox())!.width).toBeGreaterThan(normalWidth + 100);

    const samples = await sampleRestoreFade(page);
    expectFadeSamples(samples);
    expect(samples[samples.length - 1].width).toBeGreaterThan(samples[0].width + 50);
  });

  test('window resizing clamps Diffs immediately without squeezing and rebounding the CUI', async ({ page }) => {
    await createTab(page, 'Diffs');
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    await expect(workspace).toHaveCSS('width', '640px');
    for (const width of [1200, 1140, 1100, 1180, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const sample = await workspace.evaluate(async panel => {
        await new Promise(requestAnimationFrame);
        return {
          chat: document.querySelector('[data-conversation-pane]')!.getBoundingClientRect().width,
          panel: panel.getBoundingClientRect().width,
        };
      });
      expect(sample.chat).toBeGreaterThanOrEqual(WORKSPACE_LIMITS.conversationMinWidth);
      expect(sample.panel).toBe(Math.min(640, width - 240 - WORKSPACE_LIMITS.conversationMinWidth - 24));
    }
  });

  test('keeps CUI popovers unclipped at the minimum conversation width', async ({ page }) => {
    await page.evaluate(({ key }) => {
      const snapshot = JSON.parse(localStorage.getItem(key) ?? '{}') as WorkspaceSnapshot;
      localStorage.setItem(key, JSON.stringify({ ...snapshot, width: 696 }));
    }, { key: WORKSPACE_KEY });
    await page.route('**/api/settings/app', route => route.fulfill({
      json: { settings: { locale: 'en', show_todo_capsule: 'true' } },
    }));
    await page.reload();
    await waitForPageReady(page);

    const pane = page.locator('[data-conversation-pane]');
    await expect(pane).toHaveCSS('overflow-x', 'visible');
    const capsule = page.getByText(/In process:/);
    await expect(capsule).toBeVisible();
    await capsule.hover();
    const popover = page.locator('[data-slot="popover-content"]').filter({ hasText: 'Fixture task' });
    await expect(popover).toBeVisible();

    const paneBox = await pane.boundingBox();
    const popoverBox = await popover.boundingBox();
    expect(paneBox).not.toBeNull();
    expect(popoverBox).not.toBeNull();
    expect(paneBox!.width).toBeLessThan(popoverBox!.width);
    expect(popoverBox!.x).toBeLessThan(paneBox!.x);
    expect(popoverBox!.x + popoverBox!.width).toBeGreaterThan(paneBox!.x + paneBox!.width);

    const hitsPopover = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return Boolean(element?.closest('[data-slot="popover-content"]'));
    }, {
      x: paneBox!.x + paneBox!.width + 4,
      y: popoverBox!.y + popoverBox!.height / 2,
    });
    expect(hitsPopover).toBe(true);
  });

  test('closes the Todo portal when CUI becomes hidden and does not reopen it after restore', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    await enableTodoCapsule(page);
    await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));

    const capsule = page.getByText(/In process:/);
    await expect(capsule).toBeVisible();
    await capsule.hover();
    await page.clock.runFor(250);
    const popover = page.locator('[data-slot="popover-content"]').filter({ hasText: 'Fixture task' });
    await expect(popover).toBeVisible();
    await page.mouse.move(0, 0);

    await page.evaluate(() => document.querySelector<HTMLButtonElement>('button[aria-label="Fullscreen"]')?.click());
    await page.clock.runFor(50);
    await expect(page.locator('[data-conversation-pane]')).toBeHidden();
    await expect(popover).toBeHidden();

    await page.evaluate(() => document.querySelector<HTMLButtonElement>('button[aria-label="Restore"]')?.click());
    await page.clock.runFor(300);
    await expect(page.locator('[data-conversation-pane]')).toBeVisible();
    await expect(popover).toBeHidden();

    const trigger = page.getByRole('button', { name: 'Todos', exact: true });
    await trigger.hover();
    await page.clock.runFor(250);
    await expect(popover).toBeVisible();
    await page.keyboard.press('Escape');
    await page.clock.runFor(50);
    await expect(popover).toBeHidden();
  });

  test('keeps the Todo trigger mounted and fading while the conversation restores', async ({ page }) => {
    await enableTodoCapsule(page, 680);
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    const normalWidth = (await workspace.boundingBox())!.width;
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect(page.locator('[data-conversation-pane]')).toBeHidden();
    await expect.poll(async () => (await workspace.boundingBox())!.width).toBeGreaterThan(normalWidth + 100);

    const samples = await page.evaluate(async () => {
      const restore = document.querySelector<HTMLButtonElement>('button[aria-label="Restore"]');
      const pane = document.querySelector<HTMLElement>('[data-conversation-pane]');
      const composer = document.querySelector<HTMLElement>('[data-chat-composer]');
      if (!restore || !pane || !composer) throw new Error('restore targets missing');

      restore.click();
      const frames: Array<{
        paneWidth: number;
        paneOpacity: number;
        triggerHeight: number;
        composerTop: number;
        portalOpen: boolean;
      }> = [];
      const start = performance.now();
      while (performance.now() - start < 350) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        const trigger = document.querySelector<HTMLElement>('[data-todo-capsule]');
        frames.push({
          paneWidth: pane.getBoundingClientRect().width,
          paneOpacity: Number(getComputedStyle(pane).opacity),
          triggerHeight: trigger?.getBoundingClientRect().height ?? 0,
          composerTop: composer.getBoundingClientRect().top,
          portalOpen: Boolean(document.querySelector('[data-slot="popover-content"][data-state="open"]')),
        });
      }
      return frames;
    });

    const restoringFrames = samples.filter(sample => sample.paneWidth < 320 && sample.paneOpacity < 1);
    expect(restoringFrames.length).toBeGreaterThan(0);
    expect(restoringFrames.every(sample => Math.abs(sample.triggerHeight - 36) <= 1)).toBe(true);
    expect(restoringFrames.every(sample => !sample.portalOpen)).toBe(true);
    const composerTops = samples.map(sample => sample.composerTop);
    expect(Math.max(...composerTops) - Math.min(...composerTops)).toBeLessThanOrEqual(1);
  });

  test('does not retain a programmatic Todo open across restore', async ({ page }) => {
    await enableTodoCapsule(page, 680);
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    const normalWidth = (await workspace.boundingBox())!.width;
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect(page.locator('[data-conversation-pane]')).toBeHidden();
    await expect.poll(async () => (await workspace.boundingBox())!.width).toBeGreaterThan(normalWidth + 100);

    const duringRestore = await page.evaluate(async () => {
      const restore = document.querySelector<HTMLButtonElement>('button[aria-label="Restore"]');
      const pane = document.querySelector<HTMLElement>('[data-conversation-pane]');
      if (!restore || !pane) throw new Error('restore targets missing');

      const clickState = await new Promise<{
        conversationVisible: string | null;
        ariaHidden: string | null;
        portalOpen: boolean;
      }>((resolve, reject) => {
        const timeout = window.setTimeout(() => {
          observer.disconnect();
          reject(new Error('Todo trigger did not mount during restore'));
        }, 3000);
        const observer = new MutationObserver(() => {
          const trigger = document.querySelector<HTMLButtonElement>('[data-todo-capsule] button');
          if (!trigger) return;
          observer.disconnect();
          window.clearTimeout(timeout);
          const conversationVisible = pane.getAttribute('data-conversation-visible');
          const ariaHidden = pane.getAttribute('aria-hidden');
          trigger.click();
          requestAnimationFrame(() => resolve({
            conversationVisible,
            ariaHidden,
            portalOpen: Boolean(document.querySelector('[data-slot="popover-content"]')),
          }));
        });
        observer.observe(document.body, { childList: true, subtree: true });
        restore.click();
      });

      return clickState;
    });

    expect(duringRestore.conversationVisible).toBe('false');
    expect(duringRestore.ariaHidden).toBe('true');
    expect(duringRestore.portalOpen).toBe(false);
    await expect(page.locator('[data-conversation-pane]')).toHaveAttribute('data-conversation-visible', 'true');
    await expect(page.locator('[data-slot="popover-content"]')).toBeHidden();
  });

  test('opens Todo details from the keyboard', async ({ page }) => {
    await enableTodoCapsule(page);

    const trigger = page.getByRole('button', { name: 'Todos', exact: true });
    await expect(trigger).toBeVisible();
    await trigger.focus();
    await trigger.press('Enter');
    const popover = page.locator('[data-slot="popover-content"]').filter({ hasText: 'Fixture task' });
    await expect(popover).toBeVisible();
    await expect(popover).toBeFocused();
    await expect(popover).toHaveAccessibleName('Todos');
  });

  test('keeps keyboard focus in Todo details after a hover and Escape cycle', async ({ page }) => {
    await enableTodoCapsule(page);

    const trigger = page.getByRole('button', { name: 'Todos', exact: true });
    const popover = page.locator('[data-slot="popover-content"]').filter({ hasText: 'Fixture task' });
    await trigger.hover();
    await expect(popover).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();

    await trigger.focus();
    await trigger.press('Enter');
    await expect(popover).toBeVisible();
    await expect(popover).toBeFocused();
  });

  test('does not restore focus to the Todo trigger after hover close', async ({ page }) => {
    await enableTodoCapsule(page);

    const trigger = page.getByRole('button', { name: 'Todos', exact: true });
    const popover = page.locator('[data-slot="popover-content"]').filter({ hasText: 'Fixture task' });
    await trigger.hover();
    await expect(popover).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(popover).toBeHidden();
    await expect(trigger).not.toBeFocused();
  });

  test('returns focus after Escape supersedes a pending hover close', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    await enableTodoCapsule(page);
    await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));

    const trigger = page.getByRole('button', { name: 'Todos', exact: true });
    const popover = page.locator('[data-slot="popover-content"]').filter({ hasText: 'Fixture task' });
    await trigger.hover();
    await page.clock.runFor(250);
    await expect(popover).toBeVisible();

    await page.mouse.move(0, 0);
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await page.clock.runFor(250);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    await trigger.hover();
    await page.clock.runFor(250);
    await expect(popover).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await page.clock.runFor(50);
    await expect(trigger).toBeFocused();
  });

  test('keeps workspace width moving at the start of restore', async ({ page }) => {
    await createFileTab(page);
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    const normalWidth = (await workspace.boundingBox())!.width;
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect(page.locator('[data-conversation-pane]')).toBeHidden();
    await expect.poll(async () => (await workspace.boundingBox())!.width).toBeGreaterThan(normalWidth + 100);

    const widths = await page.evaluate(async () => {
      const button = document.querySelector<HTMLButtonElement>('button[aria-label="Restore"]');
      const workspace = document.querySelector<HTMLElement>('aside[aria-label="Right Workspace"]');
      if (!button || !workspace) throw new Error('restore targets missing');

      button.click();
      const samples: number[] = [];
      for (let index = 0; index < 8; index += 1) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        samples.push(workspace.getBoundingClientRect().width);
      }
      return samples;
    });

    const settledFrames = widths.slice(2, 6).map(width => Math.round(width));
    expect(new Set(settledFrames).size).toBeGreaterThan(1);
  });

  test('keeps fullscreen Tabs clear of collapsed sidebar buttons and covered by the overlay', async ({ page }) => {
    await page.evaluate(() => localStorage.setItem('zerone:chatlist-open', 'false'));
    await page.reload();
    await waitForPageReady(page);
    await createFileTab(page);
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect(page.locator('textarea[name="message"]')).toBeHidden();
    const tabBar = page.locator('[data-workspace-tab-bar]');
    const tab = page.getByRole('tab').first();
    const immediate = await tab.boundingBox();
    expect(immediate).not.toBeNull();
    await expect.poll(async () => (await tab.boundingBox())!.x).toBeLessThan(immediate!.x - 100);
    await expect.poll(async () => tabBar.evaluate(element => parseFloat(getComputedStyle(element).paddingLeft)))
      .toBeGreaterThanOrEqual(79);
    // Both the workspace width and tab bar inset transition before the overlay opens.
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    for (const element of [workspace, tabBar]) {
      await expect.poll(() => element.evaluate(node => node.getAnimations().length)).toBe(0);
    }

    const fixedControls = page.locator('[data-sidebar-fixed-controls]');
    const [before, controlsBox] = await Promise.all([tab.boundingBox(), fixedControls.boundingBox()]);
    expect(controlsBox).not.toBeNull();
    expect(before).not.toBeNull();
    expect(before!.x).toBeGreaterThanOrEqual(controlsBox!.x + controlsBox!.width + 8);
    await page.mouse.move(4, 200);
    const overlay = page.locator('[data-sidebar-overlay]');
    await expect.poll(async () => overlay.evaluate(element => element.getBoundingClientRect().width)).toBe(240);
    const after = await tab.boundingBox();
    expect(after).not.toBeNull();
    expect(after!.x).toBeCloseTo(before!.x, 0);

    const covered = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return Boolean(element?.closest('[data-sidebar-overlay]'));
    }, { x: before!.x + 24, y: before!.y + 16 });
    expect(covered).toBe(true);
    await expect(fixedControls).toHaveCSS('z-index', '52');
    const fixedButtonBox = await fixedControls.getByRole('button').first().boundingBox();
    expect(fixedButtonBox).not.toBeNull();
    const fixedAboveOverlay = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return Boolean(element?.closest('[data-sidebar-fixed-controls]'));
    }, { x: fixedButtonBox!.x + fixedButtonBox!.width / 2, y: fixedButtonBox!.y + fixedButtonBox!.height / 2 });
    expect(fixedAboveOverlay).toBe(true);
  });

  test('keeps preview actions fixed while resizing the workspace', async ({ page }) => {
    await createFileTab(page);
    await page.getByRole('treeitem', { name: /alpha\.txt/ }).click();
    await page.getByRole('button', { name: 'Hide file tree', exact: true }).click();

    const actions = page.locator('[role="tabpanel"]:visible [data-preview-actions]');
    const previewPanel = page.locator('[role="tabpanel"]:visible [data-preview-panel]');
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    const separator = page.getByRole('separator', { name: 'Resize workspace', exact: true });
    await expect(workspace).toHaveCSS('width', '640px');
    const before = await actions.boundingBox();
    const separatorBox = await separator.locator('.cursor-col-resize').boundingBox();
    expect(before).not.toBeNull();
    expect(separatorBox).not.toBeNull();

    // The preview header must not cover this portion of the separator.
    const y = before!.y + before!.height / 2;
    const x = separatorBox!.x + separatorBox!.width / 2;
    const savedWidth = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{}').width, WORKSPACE_KEY);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 40, y, { steps: 10 });
    await expect(workspace).toHaveCSS('width', '680px');
    await expect(separator).toHaveAttribute('aria-valuenow', '680');
    expect(await savedWidth()).toBe(640);
    const during = await actions.boundingBox();
    expect(during).not.toBeNull();
    expect(Math.abs((during!.x + during!.width) - (before!.x + before!.width))).toBeLessThanOrEqual(2);
    expect(await workspace.evaluate(element => getComputedStyle(element).transitionDuration)).toBe('0s');
    expect(await previewPanel.evaluate(element => getComputedStyle(element).transitionDuration)).toBe('0s');
    await page.mouse.up();
    await expect.poll(savedWidth).toBe(680);

    const after = await actions.boundingBox();
    expect(after).not.toBeNull();
    expect(Math.abs((after!.x + after!.width) - (before!.x + before!.width))).toBeLessThanOrEqual(2);
  });

  test('keeps Tab close buttons visible with a pointer cursor', async ({ page }) => {
    await createFileTab(page);
    const close = page.getByRole('button', { name: 'Close Files', exact: true });
    await expect(close).toBeVisible();
    await expect(close).toHaveCSS('cursor', 'pointer');
  });

  test('uses filename typography for Tab labels and omits the duplicate preview title', async ({ page }) => {
    await createFileTab(page);
    const tab = page.getByRole('tab').first();
    await expect(tab).toHaveCSS('font-size', '14px');
    await expect(tab).toHaveCSS('font-weight', '500');

    await page.getByRole('treeitem', { name: /alpha\.txt/ }).click();
    const preview = page.locator('[data-workspace-preview]');
    await expect(preview.getByText('alpha.txt', { exact: true })).toHaveCount(0);
    await expect(preview.getByRole('button', { name: 'Save' })).toBeVisible();
  });

  test('hides the Tab scrollbar and fades overflowing edges', async ({ page }) => {
    for (let index = 0; index < 8; index += 1) await createTab(page, 'Browser');

    const tablist = page.locator('[role="tablist"]');
    const metrics = await tablist.evaluate(element => {
      const style = getComputedStyle(element);
      return {
        overflows: element.scrollWidth > element.clientWidth,
        scrollbarWidth: style.scrollbarWidth,
        maskImage: style.maskImage,
      };
    });

    expect(metrics.overflows).toBe(true);
    expect(metrics.scrollbarWidth).toBe('none');
    expect(metrics.maskImage).not.toBe('none');
  });

  test('spans the preview action row across the workspace and moves file search below it', async ({ page }) => {
    await createFileTab(page);
    await page.getByRole('treeitem', { name: /alpha\.txt/ }).click();
    const fileTab = page.locator('[role="tabpanel"]:visible [data-workspace-file-tab]');
    const header = page.locator('[role="tabpanel"]:visible [data-preview-header]');
    const actions = header.locator('[data-preview-actions]');
    const search = page.getByPlaceholder('Filter files...');
    const toggle = actions.getByRole('button', { name: 'Hide file tree' });
    await expect(actions.getByRole('button')).toHaveCount(4);
    await expectWorkspaceToggle(toggle, true);

    const [fileTabBox, headerBox, searchBox, toggleBox, closeBox, saveBox] = await Promise.all([
      fileTab.boundingBox(),
      header.boundingBox(),
      search.boundingBox(),
      toggle.boundingBox(),
      actions.getByRole('button', { name: 'Close preview' }).boundingBox(),
      actions.getByRole('button', { name: 'Save' }).boundingBox(),
    ]);
    for (const box of [fileTabBox, headerBox, searchBox, toggleBox, closeBox, saveBox]) expect(box).not.toBeNull();
    expect(Math.abs(headerBox!.width - fileTabBox!.width)).toBeLessThanOrEqual(2);
    expect(searchBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 1);
    expect(toggleBox!.y - headerBox!.y).toBeLessThanOrEqual(16);
    expect(fileTabBox!.x + fileTabBox!.width - (toggleBox!.x + toggleBox!.width)).toBeLessThanOrEqual(16);
    expect(Math.round(toggleBox!.y)).toBe(Math.round(closeBox!.y));
    expect(toggleBox!.x).toBeGreaterThan(closeBox!.x);
    expect(toggleBox!.x - (closeBox!.x + closeBox!.width)).toBeLessThanOrEqual(8);
    expect(saveBox!.x + saveBox!.width).toBeLessThanOrEqual(toggleBox!.x);

    await toggle.click();
    const treeColumn = page.locator('[role="tabpanel"]:visible [data-file-tree-column]');
    await expect(treeColumn).toHaveAttribute('aria-hidden', 'true');
    await expect(treeColumn).toHaveCSS('width', '0px');
    await expectWorkspaceToggle(header.getByRole('button', { name: 'Show file tree' }), false);
  });

  test('uses a single border between the conversation and the preview', async ({ page }) => {
    await createFileTab(page);
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    const surface = page.locator('[role="tabpanel"]:visible [data-preview-surface]');
    await expect(workspace).toHaveCSS('border-left-width', '1px');
    await expect(surface).toHaveCSS('border-left-width', '0px');
  });

  test('shows the project folder in the preview header and opens it', async ({ page }) => {
    const opened: string[] = [];
    await page.route('**/api/files/open', route => {
      opened.push((route.request().postDataJSON() as { path: string }).path);
      return route.fulfill({ json: { success: true } });
    });
    await createFileTab(page);
    await page.getByRole('treeitem', { name: /alpha\.txt/ }).click();

    const header = page.locator('[role="tabpanel"]:visible [data-preview-header]');
    const folder = header.getByRole('button', { name: 'repo', exact: true });
    await expect(folder).toBeVisible();
    await expect(folder).toHaveCSS('padding', '6px 8px');
    await expect(page.locator('[data-file-tree]').getByText('repo', { exact: true })).toHaveCount(0);

    await folder.click();
    await expect.poll(() => opened.length).toBe(1);
    expect(opened[0]).toBe('/repo');
  });

  test('creates a file Tab and shows its file tree', async ({ page }) => {
    await createFileTab(page);
    await expect(page.getByRole('tab')).toHaveCount(1);
    await expect(page.getByPlaceholder('Filter files...')).toBeVisible();
    await expect(page.getByRole('treeitem', { name: /alpha\.txt/ })).toBeVisible();

    const emptyState = page.locator('[data-file-empty-state]');
    await expect(emptyState).toBeVisible();
    await expect(emptyState.getByText('Open file', { exact: true })).toBeVisible();
    await expect(emptyState.getByText('Select a file from the workspace tree', { exact: true })).toBeVisible();

    const emptyHeader = page.locator('[data-file-empty-header]');
    await expect(emptyHeader).toBeVisible();
    const folder = emptyHeader.getByRole('button', { name: 'repo', exact: true });
    await expect(folder).toBeVisible();
    await expect(folder).toHaveCSS('padding', '6px 8px');
    await expectWorkspaceToggle(emptyHeader.getByRole('button', { name: 'Hide file tree' }), true);

    await page.getByRole('treeitem', { name: /alpha\.txt/ }).click();
    await expect(emptyState).toBeHidden();
    await expect(emptyHeader).toHaveCount(0);
  });

  test('selecting two files updates one Tab without creating another', async ({ page }) => {
    await createFileTab(page);
    await page.getByRole('treeitem', { name: /alpha\.txt/ }).click();
    await expect(page.getByRole('tab')).toContainText('alpha.txt');
    await page.getByRole('treeitem', { name: /beta\.txt/ }).click();
    await expect(page.getByRole('tab')).toContainText('beta.txt');
    await expect(page.getByRole('tab')).toHaveCount(1);
  });

test('plus creates a second file Tab and keeps both mounted', async ({ page }) => {
    await createFileTab(page);
    await createFileTab(page);
    await expect(page.getByRole('tab')).toHaveCount(2);
    await expect(page.locator('[data-workspace-file-tab]')).toHaveCount(2);
    await expect(page.locator('[role="tabpanel"]:visible')).toHaveCount(1);
  });

  test('collapsing one file tree preserves the other Tab tree state', async ({ page }) => {
    await createFileTab(page);
    await createFileTab(page);
    const tabs = page.getByRole('tab');
    const panels = page.locator('[role="tabpanel"]');

    await panels.nth(1).getByRole('button', { name: 'Hide file tree' }).click();
    await expect(panels.nth(1).locator('[data-file-tree-column]')).toHaveAttribute('aria-hidden', 'true');

    await tabs.nth(0).click();
    await expect(panels.nth(0).locator('[data-file-tree]')).toBeVisible();
    await expect(panels.nth(1)).toBeHidden();

    await tabs.nth(1).click();
    await expect(panels.nth(1).locator('[data-file-tree-column]')).toHaveAttribute('aria-hidden', 'true');
    await expect(panels.nth(0)).toBeHidden();
    await expect(panels.nth(0).locator('[data-file-tree-column]')).toHaveAttribute('aria-hidden', 'false');
  });

  test('localizes rename patch errors in the workspace and standalone preview', async ({ page }) => {
    await page.route('**/api/git/diff?*', route => route.fulfill({
      status: 500,
      json: { code: 'GIT_RENAME_PATCH_UNAVAILABLE', error: 'Invalid rename patch' },
    }));
    await page.getByRole('button', { name: 'Diffs', exact: true }).click();
    const panel = visiblePanel(page);
    await panel.getByRole('treeitem', { name: /^M\s*alpha\.txt/ }).first().click();
    await expect(panel.getByText('Could not load the diff for the renamed file. Refresh and try again.')).toBeVisible();
    await expect(panel.getByText('Invalid rename patch')).toHaveCount(0);

    await page.route('**/api/settings/app', route => route.fulfill({ json: { settings: { locale: 'zh' } } }));
    await page.goto('/preview?path=/repo/alpha.txt&baseDir=/repo&mode=diff');
    await expect(page.getByText('无法加载重命名文件的差异，请刷新后重试。')).toBeVisible();
    await expect(page.getByText('Invalid rename patch')).toHaveCount(0);
  });

  test('Diffs appends older commits and keeps them on refresh until HEAD changes', async ({ page }) => {
    let historyKey = 'shallow';
    const commits = Array.from({ length: 31 }, (_, index) => ({
      hash: index.toString(16).padStart(7, 'a'), subject: 'Change ' + index, unpushed: index === 0,
      author: 'Alex', committedAt: '2026-01-01T12:30:00Z', tags: [],
    }));
    await page.route('**/api/git/status?*', route => {
      const params = new URL(route.request().url()).searchParams;
      if (params.has('probe')) return route.fallback();
      const offset = Number(params.get('offset'));
      return route.fulfill({ json: {
        isRepo: true, branch: 'main', localBranches: ['main'], hasUpstream: true,
        ahead: 1, behind: 0, changedFiles: [], historyKey,
        recentCommits: commits.slice(offset, offset === 0 ? 30 : offset + 20),
        hasMoreCommits: historyKey !== 'shallow' && offset === 0,
      } });
    });
    await createTab(page, 'Diffs');
    const tree = visiblePanel(page).locator('[data-git-tree]');
    await expect(tree.getByText(/^Change /)).toHaveCount(30);
    await expect(tree.getByRole('img', { name: 'Not pushed to upstream' })).toHaveCount(1);
    const more = tree.getByRole('button', { name: 'Load more commits' });
    await expect(more).toHaveCount(0);
    const refresh = async () => {
      const response = page.waitForResponse(r => r.url().includes('/api/git/status?') && !r.url().includes('probe'));
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await response;
    };
    historyKey = 'first';
    await refresh();
    await more.click();
    await expect(tree.getByText(/^Change /)).toHaveCount(31);
    await expect(more).toHaveCount(0);
    await refresh();
    await expect(tree.getByText('Change 30', { exact: true })).toBeVisible();
    historyKey = 'second';
    await refresh();
    await expect(tree.getByText(/^Change /)).toHaveCount(30);
  });

  test('Diffs shows commit details even when the subject fits', async ({ page }) => {
    await createTab(page, 'Diffs');
    const row = visiblePanel(page).getByRole('button', { name: /Update alpha/ });
    await row.hover();
    const tooltip = page.getByRole('tooltip');
    for (const value of ['Update alpha', 'abc1234', 'Alex', '2026', 'v1.0', 'stable']) {
      await expect(tooltip).toContainText(value);
    }
    await expect(row).toHaveAttribute('aria-expanded', 'false');
  });

  test('opens diffs from the launcher and distinguishes working tree and commit changes to the same file', async ({ page }) => {
    await page.getByRole('button', { name: 'Diffs', exact: true }).click();
    const panel = visiblePanel(page);
    const tree = panel.locator('[data-git-tree]');
    const left = panel.locator('[data-workspace-preview]');
    const empty = left.locator('[data-diffs-empty-state]');
    await expect(panel.getByText('main', { exact: true })).toBeVisible();
    await expectWorkspaceToggle(panel.getByRole('button', { name: 'Hide Git tree' }), true);
    await expect(panel.locator('[data-file-tree]')).toHaveCount(0);
    await expect(empty).toBeVisible();
    await expectGitTreeBesidePreview(panel);
    const rows = tree.getByRole('treeitem', { name: /^M\s*alpha\.txt/ });
    const preview = left.locator('[data-preview-panel]');
    await rows.first().click();
    await expect(preview.getByText('working tree line', { exact: true })).toBeVisible();
    await expect(empty).toBeHidden();
    await expectGitTreeBesidePreview(panel);
    await tree.getByRole('button', { name: /Update alpha/ }).click();
    await rows.nth(1).click();
    await expect(preview.getByText('committed line', { exact: true })).toBeVisible();
    await expectGitTreeBesidePreview(panel);
    await expect(rows.first()).toHaveAttribute('aria-selected', 'false');
    await expect(rows.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('Diffs');
    await expect(page.getByRole('tab')).toHaveCount(1);
    await rows.nth(1).click();
    await expect(preview).toBeHidden();
    await expect(empty).toBeVisible();
  });

  test('expands hidden lines independently above, between and below changes, per revision', async ({ page }) => {
    await page.route('**/api/git/diff?*', route => {
      const revision = new URL(route.request().url()).searchParams.has('commit') ? 'commit' : 'working';
      const tail = revision === 'commit' ? [...Array.from({ length: 20 }, (_, i) => `tail ${i + 1}`), 'last'] : ['last'];
      return route.fulfill({ json: {
        path: 'alpha.txt', status: 'M', additions: 3, deletions: 2, binary: false, truncated: false,
        diff: '@@ -3 +3,2 @@\n-old\n+updated\n+added\n@@ -65 +66 @@\n-later\n+changed\n',
        context: [
          { before: { oldStart: 1, newStart: 1, lines: [`${revision} first`, ''] } },
          {
            before: { oldStart: 4, newStart: 5, lines: Array.from({ length: 61 }, (_, i) => `line ${i + 4}`) },
            after: { oldStart: 66, newStart: 67, lines: tail },
          },
        ],
      } });
    });
    await createTab(page, 'Diffs');
    const panel = visiblePanel(page);
    const files = panel.getByRole('treeitem', { name: /^M\s*alpha\.txt/ });
    await files.first().click();
    const preview = panel.locator('[data-workspace-preview]');
    const button = (name: string) => preview.getByRole('button', { name, exact: true });
    const row = (content: string) => preview.getByRole('row').filter({ has: page.getByText(content, { exact: true }) });
    await expect(button('Expand 2 hidden lines')).toBeVisible();
    await expect(row('working first')).toHaveCount(0);
    await button('Expand 2 hidden lines').press('Enter');
    await expect(row('working first').getByRole('cell')).toHaveText(['1', '1', 'working first']);
    await expect(row('last')).toHaveCount(0);
    await button('Expand 20 lines below').click();
    await expect(row('line 23').getByRole('cell')).toHaveText(['23', '24', 'line 23']);
    await expect(row('line 24')).toHaveCount(0);
    await expect(button('Expand 20 lines above')).toHaveCount(0);
    await button('Expand all (41 remaining)').click();
    await expect(row('line 64').getByRole('cell')).toHaveText(['64', '65', 'line 64']);
    await button('Expand 1 hidden line').click();
    await expect(row('last').getByRole('cell')).toHaveText(['66', '67', 'last']);
    await expect(preview.getByRole('row')).toHaveCount(69);
    await expect(preview.getByRole('button', { name: /^Expand/ })).toHaveCount(0);
    await expect(preview.locator('[data-preview-header]')).toContainText('+3-2');

    await panel.getByRole('button', { name: /Update alpha/ }).click();
    await files.nth(1).click();
    await expect(button('Expand 2 hidden lines')).toBeVisible();
    await expect(row('working first')).toHaveCount(0);
    await button('Expand 2 hidden lines').click();
    await expect(row('commit first')).toBeVisible();
    await button('Expand 20 lines above').click();
    await expect(row('line 45').getByRole('cell')).toHaveText(['45', '46', 'line 45']);
    await expect(row('line 44')).toHaveCount(0);
    await button('Expand all (41 remaining)').click();
    await expect(row('line 4').getByRole('cell')).toHaveText(['4', '5', 'line 4']);
    await button('Expand 20 lines below').click();
    await expect(row('tail 20')).toBeVisible();
    await expect(row('last')).toHaveCount(0);
    await button('Expand all (1 remaining)').click();
    await expect(row('last').getByRole('cell')).toHaveText(['86', '87', 'last']);
  });

  test('resizes, hides and restores the right Git tree without losing the open diff', async ({ page }) => {
    await createTab(page, 'Diffs');
    const panel = visiblePanel(page);
    const column = panel.locator('[data-git-tree-column]');
    const preview = panel.locator('[data-workspace-preview] [data-preview-panel]');
    const line = preview.getByText('working tree line', { exact: true });
    await column.getByRole('treeitem', { name: /alpha\.txt/ }).click();
    await expect(line).toBeVisible();

    // The diff can be visible before the workspace and preview finish opening.
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toHaveCSS('width', '640px');
    const width = (locator: Locator) => locator.evaluate(element => element.getBoundingClientRect().width);
    const fullWidth = await width(panel);
    const surface = preview.locator('[data-preview-surface]');
    await expect.poll(async () => Math.abs(await width(surface) + await width(column) - fullWidth)).toBeLessThanOrEqual(1);
    const handle = column.locator('.cursor-col-resize');
    const [grip, initial] = await Promise.all([handle.boundingBox(), column.boundingBox()]);
    if (!grip || !initial) throw new Error('Missing Git tree resize handle');
    const x = grip.x + grip.width / 2;
    const y = grip.y + grip.height / 2;
    const savedWidth = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{}').fileTreeWidth, WORKSPACE_KEY);
    expect(initial.width).toBe(220);
    const resized = initial.width + 150;
    await expect.poll(savedWidth).toBe(initial.width);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 64, y, { steps: 8 });
    expect(await width(column)).toBe(initial.width + 64);
    expect(Math.abs(await width(surface) + initial.width + 64 - fullWidth)).toBeLessThanOrEqual(2);
    expect(await savedWidth()).toBe(initial.width);
    // Crossing the lower limit and reversing must keep the divider under the pointer.
    await page.mouse.move(x + 100, y);
    await expect.poll(() => width(column)).toBe(192);
    await page.mouse.move(x - 150, y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(savedWidth).toBe(resized);
    await expect.poll(async () => Math.abs(await width(column) - resized)).toBeLessThanOrEqual(1);
    await expectGitTreeBesidePreview(panel);
    await expect.poll(async () => Math.abs(await width(preview) + resized - fullWidth)).toBeLessThanOrEqual(2);

    await panel.getByRole('button', { name: 'Hide Git tree', exact: true }).click();
    await expect(column).toHaveAttribute('aria-hidden', 'true');
    await expect.poll(async () => Math.abs(await width(preview) - fullWidth)).toBeLessThanOrEqual(2);
    await expect(line).toBeVisible();
    const showTree = panel.getByRole('button', { name: 'Show Git tree', exact: true });
    await expectWorkspaceToggle(showTree, false);
    await showTree.click();
    await expect(column).toHaveAttribute('aria-hidden', 'false');
    await expectWorkspaceToggle(panel.getByRole('button', { name: 'Hide Git tree' }), true);
    await expect.poll(async () => Math.abs(await width(column) - resized)).toBeLessThanOrEqual(1);
    await expectGitTreeBesidePreview(panel);
    await expect(line).toBeVisible();
  });

  test('opens and reuses diffs from the plus menu without changing the Files selection or Todo', async ({ page }) => {
    await createFileTab(page);
    await page.getByRole('treeitem', { name: /beta\.txt/ }).click();
    await openSourceEditor(visiblePanel(page));
    await replaceEditorText(visiblePanel(page).locator('.cm-content'), 'unsaved beta');
    const shared = page.locator('[data-workspace-shared-panels]');
    await expect(shared).toContainText('Fixture task');
    await expect(shared).not.toContainText('main');
    await expect(shared.getByRole('treeitem', { name: /alpha\.txt/ })).toHaveCount(0);

    await createTab(page, 'Diffs');
    await expect(shared).toBeHidden();
    await visiblePanel(page).getByRole('treeitem', { name: /alpha\.txt/ }).click();
    await expect(visiblePanel(page).getByText('working tree line', { exact: true })).toBeVisible();

    await page.getByRole('tab').filter({ hasText: 'beta.txt' }).click();
    await expect(visiblePanel(page).locator('.cm-content')).toHaveText('unsaved beta');
    await expect(visiblePanel(page).getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
    await expect(shared).toBeVisible();
    await expect(shared).toContainText('Fixture task');
    await createTab(page, 'Diffs');
    await expect(page.getByRole('tab')).toHaveCount(2);
    await expect(page.getByRole('tab', { selected: true })).toHaveText('Diffs');
    await expect(visiblePanel(page).getByText('working tree line', { exact: true })).toBeVisible();
  });

  test('keeps Todo at the workspace bottom across the full width', async ({ page }) => {
    await createFileTab(page);
    await page.getByRole('treeitem', { name: /alpha\.txt/ }).click();
    const tree = page.locator('[role="tabpanel"]:visible [data-file-tree]');
    const preview = page.locator('[role="tabpanel"]:visible [data-workspace-preview]');
    const shared = page.locator('[data-workspace-shared-panels]');
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    const [treeBox, previewBox, sharedBox, workspaceBox] = await Promise.all([
      tree.boundingBox(),
      preview.boundingBox(),
      shared.boundingBox(),
      workspace.boundingBox(),
    ]);
    expect(treeBox).not.toBeNull();
    expect(previewBox).not.toBeNull();
    expect(sharedBox).not.toBeNull();
    expect(workspaceBox).not.toBeNull();
    expect(treeBox!.x).toBeGreaterThan(previewBox!.x);
    expect(Math.abs(sharedBox!.x - workspaceBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(sharedBox!.width - workspaceBox!.width)).toBeLessThanOrEqual(1);
  });

  test('expands the preview to the far right when the file tree is hidden', async ({ page }) => {
    await createFileTab(page);
    await page.getByRole('treeitem', { name: /alpha\.txt/ }).click();
    const wrapper = page.locator('[role="tabpanel"]:visible [data-workspace-preview]');
    const panel = page.locator('[role="tabpanel"]:visible [data-preview-panel]');
    await expect(panel.getByRole('button', { name: 'Save' })).toBeVisible();
    const before = await panel.boundingBox();
    expect(before).not.toBeNull();

    await wrapper.getByRole('button', { name: 'Hide file tree' }).click();
    await expect(page.locator('[role="tabpanel"]:visible [data-file-tree-column]')).toHaveAttribute('aria-hidden', 'true');
    await expect.poll(async () => {
      const [panelBox, wrapperBox] = await Promise.all([panel.boundingBox(), wrapper.boundingBox()]);
      return panelBox && wrapperBox ? Math.abs(panelBox.width - wrapperBox.width) : Number.POSITIVE_INFINITY;
    }).toBeLessThanOrEqual(1);

    const after = await panel.boundingBox();
    expect(after).not.toBeNull();
    expect(after!.width).toBeGreaterThan(before!.width);
  });
});

test.describe('Right workspace launcher shortcut @workspace', () => {
  test('⌘T opens the blank launcher and toggles it closed', async ({ page }) => {
    await seedWorkspace(page, { open: false });
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    const shortcut = process.platform === 'darwin' ? 'Meta+t' : 'Control+t';

    await expect(workspace).toBeHidden();
    await page.keyboard.press(shortcut);
    await expect(workspace).toBeVisible();
    await expect(page.getByRole('button', { name: 'Files', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Browser', exact: true })).toBeVisible();

    await page.keyboard.press(shortcut);
    await expect(workspace).toBeHidden();
  });
});

for (const platform of ['darwin', 'win32'] as const) {
  test(`keeps the same workspace button visible and stationary on ${platform} @workspace`, async ({ page }) => {
    if (platform === 'win32') await page.setViewportSize({ width: 680, height: 800 });
    await seedWorkspace(page, { open: false, platform });
    const controls = page.locator('[data-workspace-header-controls]');
    const toggle = controls.getByRole('button').first();
    await expect(controls.getByRole('button')).toHaveCount(platform === 'win32' ? 4 : 1);
    await expect(toggle).toHaveAccessibleName('Right Workspace');
    await expect(toggle).toBeEnabled();
    const exportButton = page.getByRole('button', { name: 'Export conversation', exact: true });
    await expect(exportButton).toBeVisible();
    const toggleLeft = (await toggle.boundingBox())!.x;
    await expect.poll(async () => {
      const box = await exportButton.boundingBox();
      return box!.x + box!.width;
    }).toBeLessThanOrEqual(toggleLeft);
    const stable = await toggle.evaluate(async button => {
      if (!(button instanceof HTMLButtonElement)) throw new Error('Missing workspace toggle');
      button.focus();
      const { x, y, width, height } = button.getBoundingClientRect();
      for (const expanded of [true, false]) {
        button.click();
        const start = performance.now();
        do {
          await new Promise(requestAnimationFrame);
          const rect = button.getBoundingClientRect();
          if (!button.isConnected || document.activeElement !== button
            || rect.x !== x || rect.y !== y || rect.width !== width || rect.height !== height
            || !button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
            || document.elementFromPoint(x + width / 2, y + height / 2)?.closest('button') !== button) return false;
        } while (performance.now() - start < 250);
        if (button.getAttribute('aria-expanded') !== String(expanded)) return false;
        const actions = document.querySelector('[data-workspace-tab-actions]');
        if (expanded && actions && actions.getBoundingClientRect().right > x) return false;
      }
      return true;
    });
    expect(stable).toBe(true);
    await expect(toggle).toBeFocused();
  });
}

test.describe('Right workspace responsive file tree @workspace', () => {
  test('fullscreen uses the latest viewport before resize idle', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 800 });
    await seedWorkspace(page);
    await createFileTab(page);
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    await page.setViewportSize({ width: 1300, height: 800 });
    await expect(workspace.getByRole('separator', { name: 'Resize workspace', exact: true })).toHaveAttribute('aria-valuemax', '716');
    await page.evaluate(() => {
      window.addEventListener('resize', () => {
        document.querySelector<HTMLButtonElement>('button[aria-label="Fullscreen"]')!.click();
      }, { once: true });
    });
    await page.setViewportSize({ width: 1600, height: 800 });
    await expect(workspace).toHaveCSS('width', '1360px', { timeout: 2000 });
  });

  test('compact chat toolbar swaps the directory for an icon without overlapping actions', async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 800 });
    await seedWorkspace(page, { width: 800, sessionTitle: 'A long session title that needs truncation' });
    const toolbar = page.locator('[data-chat-toolbar]');
    const directory = toolbar.getByRole('button', { name: 'repo', exact: true });
    const positions: number[][] = [];
    for (let width = 1392; width >= 1384; width--) {
      await page.setViewportSize({ width, height: 800 });
      await expect(toolbar).toHaveCSS('width', `${width - 1042}px`);
      positions.push(await toolbar.evaluate(root => {
        const title = root.querySelector('h2')!;
        return [title.getBoundingClientRect().width, title.nextElementSibling!.getBoundingClientRect().x];
      }));
    }
    expect(positions).toEqual(positions.map(() => positions[0]));
    for (const width of [1500, 1100, 1500]) {
      await page.setViewportSize({ width, height: 800 });
      const compact = width === 1100;
      await expect(directory.locator('svg')).toBeVisible({ visible: compact });
      await expect(directory.getByText('repo')).toBeVisible({ visible: !compact });
      if (compact) {
        const search = toolbar.getByRole('button', { name: 'Search', exact: true });
        const buttonStyle = (button: Locator) => button.evaluate(el => {
          const { width, height, padding, gap } = getComputedStyle(el);
          return { width, height, padding, gap };
        });
        await expect.poll(() => buttonStyle(directory)).toEqual(await buttonStyle(search));
      }
      const folder = await directory.boundingBox();
      const actions = await toolbar.locator(':scope > div:last-child').boundingBox();
      expect(folder!.x + folder!.width).toBeLessThanOrEqual(actions!.x);
    }
  });

  test('window drag keeps CUI, preview and wide Git tree stable through resize idle', async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 800 });
    await seedWorkspace(page, { width: 800, fileTreeWidth: 520 });
    await createTab(page, 'Diffs');
    const panel = visiblePanel(page);
    await expect(panel.locator('[data-git-tree-column]')).toHaveCSS('width', '480px');
    for (const width of [1400, 1250, 1100, 1230, 1500]) {
      await page.setViewportSize({ width, height: 800 });
      const frames = await panel.evaluate(async root => {
        const chat = document.querySelector('[data-conversation-pane]')!;
        const preview = root.querySelector('[data-workspace-preview]')!;
        const tree = root.querySelector('[data-git-tree-column]')!;
        const samples = [];
        const start = performance.now();
        do {
          await new Promise(requestAnimationFrame);
          samples.push([chat, preview, tree].map(el => el.getBoundingClientRect().width));
        } while (performance.now() - start < 380);
        return samples;
      });
      const workspace = Math.min(800, width - 240 - WORKSPACE_LIMITS.conversationMinWidth - 24);
      const tree = Math.floor(workspace * WORKSPACE_LIMITS.maxFileTreeWidthRatio);
      for (const [chat, preview, column] of frames) {
        expect(chat).toBe(width - 242 - workspace);
        expect(column).toBe(tree);
        expect(preview).toBe(workspace - 1 - tree);
      }
    }
  });

  test('keeps the tree within 60% during an outer drag without losing its preferred width', async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 800 });
    await seedWorkspace(page, { width: 800, fileTreeWidth: 520 });
    await createFileTab(page);
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    const column = visiblePanel(page).locator('[data-file-tree-column]');
    await expect(workspace).toHaveCSS('width', '800px');
    const handle = page.getByRole('separator', { name: 'Resize workspace' }).locator('.cursor-col-resize');
    const grip = await handle.boundingBox();
    if (!grip) throw new Error('Missing workspace resize handle');
    const x = grip.x + grip.width / 2;
    const y = grip.y + grip.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 600, y);
    await expect(workspace).toHaveCSS('width', '320px');
    await expect(column).toHaveCSS('width', '192px');
    await page.mouse.move(x - 100, y);
    await expect(workspace).toHaveCSS('width', '900px');
    await expect(column).toHaveCSS('width', '520px');
    await page.mouse.move(x + 200, y);
    await expect(workspace).toHaveCSS('width', '600px');
    expect(Math.abs((await column.boundingBox())!.width - 360)).toBeLessThanOrEqual(1);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{}'), WORKSPACE_KEY))
      .toMatchObject({ width: 600, fileTreeWidth: 520 });
  });

  test('fits both trees at 192px in the smallest workspace and restores their 220px default', async ({ page }) => {
    await seedWorkspace(page, { width: 320 });
    await createFileTab(page);
    const panel = visiblePanel(page);
    await expect(panel.locator('[data-file-tree-column]')).toHaveCSS('width', '192px');
    await createTab(page, 'Diffs');
    await expect(panel.locator('[data-git-tree-column]')).toHaveCSS('width', '192px');
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect(panel.locator('[data-git-tree-column]')).toHaveCSS('width', '220px');
    await page.getByRole('tab').filter({ hasText: 'Files' }).click();
    await expect(panel.locator('[data-file-tree-column]')).toHaveCSS('width', '220px');
  });

  test('keeps same-name changes distinct in collapsed Git folders and in a narrow pane', async ({ page }) => {
    await seedWorkspace(page, { width: 420, fileTreeWidth: 360, gitPaths: ['src/app/index.ts', 'src/lib/index.ts', 'README.md'] });
    await createTab(page, 'Diffs');
    const panel = visiblePanel(page);
    const tree = panel.locator('[data-git-tree]');
    const header = panel.locator('[data-preview-header]');
    const files = tree.getByRole('treeitem', { name: /^M\s*index\.ts/ });
    await expect(files).toHaveCount(2);
    await files.first().click();
    await expect(header).toContainText('src/app/index.ts');
    await tree.getByRole('button', { name: 'app', exact: true }).click();
    await expect(files).toHaveCount(1);
    await files.first().click();
    await expect(header).toContainText('src/lib/index.ts');
    await expect(panel.getByText('working tree line', { exact: true })).toBeVisible();
    await expectGitTreeBesidePreview(panel);
    await tree.getByRole('button', { name: 'app', exact: true }).click();
    await expect(files).toHaveCount(2);
    await expect(files.first()).toHaveAttribute('aria-selected', 'false');
    await expect(files.last()).toHaveAttribute('aria-selected', 'true');
  });

  test('caps a wide file tree at 60% without overwriting the saved width', async ({ page }) => {
    await page.setViewportSize({ width: 1500, height: 800 });
    await seedWorkspace(page, { width: 800, fileTreeWidth: 520 });
    await createFileTab(page);
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toHaveCSS('width', '800px');
    const tree = page.locator('[role="tabpanel"]:visible [data-file-tree]');
    const preview = page.locator('[role="tabpanel"]:visible [data-workspace-preview]');
    await expect(tree).toHaveAttribute('data-tree-overlay', 'false');
    const [treeBox, previewBox] = await Promise.all([tree.boundingBox(), preview.boundingBox()]);
    expect(treeBox).not.toBeNull();
    expect(previewBox).not.toBeNull();
    expect(Math.abs(treeBox!.width - 480)).toBeLessThanOrEqual(1);
    expect(Math.abs(previewBox!.width - 320)).toBeLessThanOrEqual(1);
    expect(treeBox!.x).toBeGreaterThan(previewBox!.x);
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect(visiblePanel(page).locator('[data-file-tree-column]')).toHaveCSS('width', '520px');
    await createTab(page, 'Diffs');
    await expect(visiblePanel(page).locator('[data-git-tree-column]')).toHaveCSS('width', '520px');
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(visiblePanel(page).locator('[data-git-tree-column]')).toHaveCSS('width', '480px');
  });

  test('keeps a narrow tree inline with the remaining preview width', async ({ page }) => {
    await seedWorkspace(page, { width: 600, fileTreeWidth: 240 });
    await createFileTab(page);
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toHaveCSS('width', '600px');
    await expect(page.locator('[role="tabpanel"]:visible [data-file-tree]')).toHaveAttribute('data-tree-overlay', 'false');
  });

  test('uses the outer overlay when conversation cannot keep its 320px minimum', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 800 });
    await seedWorkspace(page);
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    await expect(workspace).toHaveCSS('position', 'fixed');
    await expect(workspace).toHaveCSS('max-width', '576px');
  });

  test('fades CUI without width growth when restoring in overlay mode', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 800 });
    await seedWorkspace(page);
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    await expect(workspace).toHaveCSS('position', 'fixed');

    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect(page.locator('[data-conversation-pane]')).toBeHidden();

    const samples = await sampleRestoreFade(page);
    expectFadeSamples(samples);
    const widths = samples.map(sample => sample.width);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
  });
});

test.describe('Right workspace accessibility @workspace', () => {
  test('supports tab keyboard focus, close focus transfer, and Escape focus return', async ({ page }) => {
    await seedWorkspace(page, {
      tabs: [browserTab('one', 'Browser 1'), browserTab('two', 'Browser 2'), browserTab('three', 'Browser 3')],
      activeTabId: 'one',
    });
    const tabs = page.getByRole('tab');
    const panels = page.locator('[role="tabpanel"]');
    await expect(panels).toHaveCount(3);
    await expect(panels.nth(1)).toBeHidden();
    await expect(panels.nth(1)).toHaveAttribute('aria-hidden', 'true');
    expect(await panels.nth(1).evaluate(element => (element as HTMLElement).inert)).toBe(true);

    await tabs.nth(0).focus();
    await page.keyboard.press('ArrowRight');
    await expect(tabs.nth(1)).toBeFocused();
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('End');
    await expect(tabs.nth(2)).toBeFocused();
    await page.keyboard.press('Home');
    await expect(tabs.nth(0)).toBeFocused();

    await tabs.nth(0).getByRole('button', { name: 'Close Browser 1' }).click();
    await expect(tabs.nth(0)).toHaveText('Browser 2');
    await expect(tabs.nth(0)).toBeFocused();

    const plus = page.getByRole('button', { name: 'New Tab', exact: true });
    await plus.click();
    await expect(page.getByRole('menu', { name: 'New Tab' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu', { name: 'New Tab' })).toHaveCount(0);
    await expect(plus).toBeFocused();
  });

  test('exposes translated control names and launcher descriptions', async ({ page }) => {
    await seedWorkspace(page, { terminalAvailable: true });
    await expect(page.getByRole('button', { name: 'Files', exact: true }))
      .toHaveAccessibleDescription('Browse project files and preview them in a separate Tab');
    await expect(page.getByRole('button', { name: 'Diffs', exact: true }))
      .toHaveAccessibleDescription('Review changes in the working tree and recent commits');
    await expect(page.getByRole('button', { name: 'Browser', exact: true }))
      .toHaveAccessibleDescription('Browse websites or preview a local server');
    await expect(page.getByRole('button', { name: 'Terminal', exact: true }))
      .toHaveAccessibleDescription('Open a terminal in this session');
    await expect(page.getByRole('button', { name: 'Fullscreen', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Collapse workspace', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
  });
});

test.describe('Right workspace Tab lifecycle @workspace', () => {
  test('rechecks a clean repository on focus and returns to the launcher when Git disappears', async ({ page }) => {
    await seedWorkspace(page, { gitRepo: false });
    await page.route('**/api/git/status?*', route => route.fulfill({
      json: {
        isRepo: true, branch: 'main', localBranches: ['main'], detached: false, dirty: false,
        changedFiles: [], ahead: 0, behind: 0, hasUpstream: false, recentCommits: [],
      },
    }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByRole('button', { name: 'Diffs', exact: true }).click();
    await expect(visiblePanel(page).getByText('No changes', { exact: true })).toBeVisible();
    await page.route('**/api/git/status?*', route => route.fulfill({ json: { isRepo: false } }));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByRole('tab')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Files', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Diffs', exact: true })).toHaveCount(0);
  });

  test('hides diffs from both the launcher and plus menu outside a Git work tree', async ({ page }) => {
    const probe = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/git/status' && url.searchParams.get('probe') === '1';
    });
    await seedWorkspace(page, { gitRepo: false });
    await probe;
    await expect(page.getByRole('button', { name: 'Files', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Diffs', exact: true })).toHaveCount(0);
    await createFileTab(page);
    await page.getByRole('button', { name: 'New Tab', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Files', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Diffs', exact: true })).toHaveCount(0);
  });

  test('hides a restored diffs Tab and keeps Files available when the directory is no longer a repository', async ({ page }) => {
    await seedWorkspace(page);
    await createFileTab(page);
    await createTab(page, 'Diffs');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('Diffs');
    await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), WORKSPACE_KEY))
      .toMatchObject({ tabs: [{ kind: 'file' }, { kind: 'diffs' }] });
    await page.route('**/api/git/status?*', route => route.fulfill({ json: { isRepo: false } }));
    await page.reload();
    await waitForPageReady(page);
    await expect(page.getByRole('tab')).toHaveCount(1);
    await expect(page.getByRole('tab', { selected: true })).toHaveText('Files');
    await expect(visiblePanel(page).locator('[data-file-tree]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close Diffs', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Close Files', exact: true }).click();
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toBeHidden();
  });

  test('restores a commit diff without activating a background terminal during the repository probe', async ({ page }) => {
    let releaseProbe!: () => void;
    const gitProbeReady = new Promise<void>(resolve => { releaseProbe = resolve; });
    await seedWorkspace(page, { ...savedCommitWorkspace(), gitProbeReady });
    await expect(page.getByRole('tab', { selected: true })).toHaveCount(0);
    expect((await terminalMock(page)).created).toHaveLength(0);
    releaseProbe();
    await expect(page.getByRole('tab', { selected: true })).toHaveText('Diffs');
    await expect(visiblePanel(page).getByText('committed line', { exact: true })).toBeVisible();
    expect((await terminalMock(page)).created).toHaveLength(0);
  });

  test('retries a failed Git probe without starting the background terminal or losing the commit', async ({ page }) => {
    let error: number | undefined = 500;
    await seedWorkspace(page, { ...savedCommitWorkspace(), gitStatusError: () => error });
    await expect(page.getByText(/Couldn’t check the Git repository/)).toBeVisible();
    await expect(page.getByRole('tab', { selected: true })).toHaveCount(0);
    expect((await terminalMock(page)).created).toEqual([]);

    error = undefined;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByRole('tab', { selected: true })).toHaveText('Diffs');
    const panel = visiblePanel(page);
    await expect(panel.getByText('committed line', { exact: true })).toBeVisible();
    await expect(panel.getByText('main', { exact: true })).toBeVisible();
    expect((await terminalMock(page)).created).toEqual([]);
  });

  test('keeps the saved diff and Git tree state across a failed status refresh and recovery', async ({ page }) => {
    let error: number | undefined;
    const gitPaths = ['alpha.txt'];
    await seedWorkspace(page, { ...savedCommitWorkspace(), gitPaths, gitStatusError: () => error });
    const panel = visiblePanel(page);
    await expect(panel.getByText('main', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Hide Git tree' }).click();
    error = 503;
    const failed = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/git/status' && !url.searchParams.has('probe') && response.status() === 503;
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await failed;
    await expect(page.getByRole('tab', { selected: true })).toHaveText('Diffs');
    await expect(panel.getByText('committed line', { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), WORKSPACE_KEY))
      .toMatchObject({
        activeTabId: 'changes',
        tabs: [{ kind: 'terminal' }, {
          kind: 'diffs', state: { currentPath: '/repo/alpha.txt', revision: 'abc1234', treeVisible: false },
        }],
      });

    error = undefined;
    gitPaths.push('beta.txt');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await panel.getByRole('button', { name: 'Show Git tree' }).click();
    await expect(panel.getByRole('treeitem', { name: /^M\s*beta\.txt/ })).toBeVisible();
    await expect(panel.getByText('committed line', { exact: true })).toBeVisible();
    expect((await terminalMock(page)).created).toEqual([]);
  });

  test('honors a manual tab selection while the Git probe is failing', async ({ page }) => {
    let error: number | undefined = 503;
    await seedWorkspace(page, { ...savedCommitWorkspace(), gitStatusError: () => error });
    await expect(page.getByText(/Couldn’t check the Git repository/)).toBeVisible();
    const terminal = page.getByRole('tab');
    await expect(terminal).toHaveAttribute('tabindex', '0');
    await terminal.focus();
    expect((await terminalMock(page)).created).toEqual([]);
    await terminal.press('Enter');
    await expect.poll(async () => (await terminalMock(page)).created.length).toBe(1);
    error = undefined;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByRole('tab', { name: /Diffs/ })).toHaveAttribute('aria-selected', 'false');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('Terminal 1');
    expect((await terminalMock(page)).created).toHaveLength(1);
  });

  test('closing the last Tab closes the workspace and the toolbar switch reopens the launcher', async ({ page }) => {
    await seedWorkspace(page);
    await createTab(page, 'Browser');
    await page.getByRole('tab', { selected: true }).getByRole('button', { name: 'Close Browser 1' }).click();
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toBeHidden();

    await page.getByRole('button', { name: 'Right Workspace', exact: true }).click();
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Files', exact: true })).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0);
  });

  test('multiple browser and terminal Tabs coexist without recreating hidden terminals', async ({ page }) => {
    await seedWorkspace(page, { terminalAvailable: true });
    await createTab(page, 'Terminal');
    await expect(page.locator('[data-terminal-surface]')).toHaveCount(1);
    await expect.poll(async () => (await terminalMock(page)).created.length).toBe(1);
    await createTab(page, 'Browser');
    await createTab(page, 'Terminal');
    await expect(page.locator('[data-terminal-surface]')).toHaveCount(2);
    await expect.poll(async () => (await terminalMock(page)).created.length).toBe(2);
    await createTab(page, 'Browser');

    await expect(page.getByRole('tab')).toHaveCount(4);
    await expect(page.locator('[role="tabpanel"]')).toHaveCount(4);
    await expect(page.locator('[role="tabpanel"]:visible')).toHaveCount(1);
    await page.getByRole('tab').filter({ hasText: 'Browser 1' }).click();
    await expect(page.locator('[data-terminal-surface]').first()).toBeHidden();
    await expect(page.locator('[data-terminal-surface]').nth(1)).toBeHidden();
    expect((await terminalMock(page)).created).toHaveLength(2);
  });

  test('hides terminal entry when capability is unavailable', async ({ page }) => {
    await seedWorkspace(page, { terminalAvailable: false });
    await expect(page.getByRole('button', { name: 'Files', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Browser', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Terminal', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'New Tab', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Terminal', exact: true })).toHaveCount(0);
  });

  test('collapsing the workspace does not kill an existing terminal', async ({ page }) => {
    await seedWorkspace(page, { terminalAvailable: true });
    await createTab(page, 'Terminal');
    await expect(page.locator('[data-terminal-surface]')).toBeVisible();
    await expect.poll(async () => (await terminalMock(page)).created.length).toBe(1);

    await page.getByRole('button', { name: 'Collapse workspace', exact: true }).click();
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toBeHidden();
    expect((await terminalMock(page)).killed).toHaveLength(0);

    await page.getByRole('button', { name: 'Right Workspace', exact: true }).click();
    await expect(page.locator('[data-terminal-surface]')).toBeVisible();
    expect((await terminalMock(page)).created).toHaveLength(1);
    expect((await terminalMock(page)).killed).toHaveLength(0);
  });
});

test.describe('Right workspace file Tab regressions @workspace', () => {
  test('an inactive dirty file Tab survives Tab switches', async ({ page }) => {
    await seedWorkspace(page);
    await createFileTab(page);
    await page.getByRole('treeitem', { name: /alpha\.txt/ }).click();
    const firstPanel = page.locator('[role="tabpanel"]').nth(0);
    await openSourceEditor(firstPanel);
    const editor = firstPanel.locator('.cm-content');
    await replaceEditorText(editor, 'dirty alpha draft');
    await expect(firstPanel.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();

    await createTab(page, 'Browser');
    await expect(firstPanel).toBeHidden();
    await expect(firstPanel.locator('.cm-content')).toHaveText('dirty alpha draft');
    await page.getByRole('tab').filter({ hasText: 'alpha.txt' }).click();
    await expect(firstPanel.locator('.cm-content')).toHaveText('dirty alpha draft');
    await expect(firstPanel.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  });

  test('same-path file Tabs preserve independent dirty state', async ({ page }) => {
    await seedWorkspace(page, {
      tabs: [fileTab('one', '/repo/alpha.txt'), fileTab('two', '/repo/alpha.txt')],
      activeTabId: 'one',
    });
    const panels = page.locator('[role="tabpanel"]');
    const firstEditor = panels.nth(0).locator('.cm-content');
    const secondEditor = panels.nth(1).locator('.cm-content');
    await openSourceEditor(panels.nth(0));
    await replaceEditorText(firstEditor, 'first independent draft');

    await page.getByRole('tab').nth(1).click();
    await openSourceEditor(panels.nth(1));
    await replaceEditorText(secondEditor, 'second independent draft');

    await page.getByRole('tab').nth(0).click();
    await expect(firstEditor).toHaveText('first independent draft');
    await expect(panels.nth(0).getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
    await page.getByRole('tab').nth(1).click();
    await expect(secondEditor).toHaveText('second independent draft');
    await expect(panels.nth(1).getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  });

  test('⌘F opens search only in the active file Tab', async ({ page }) => {
    await seedWorkspace(page, {
      tabs: [fileTab('one', '/repo/alpha.txt'), fileTab('two', '/repo/beta.txt')],
      activeTabId: 'one',
    });
    const panels = page.locator('[role="tabpanel"]');
    await openSourceEditor(panels.nth(0));
    const shortcut = process.platform === 'darwin' ? 'Meta+f' : 'Control+f';
    await page.keyboard.press(shortcut);
    await expect(panels.nth(0).getByPlaceholder('Find...')).toBeVisible();
    await expect(panels.nth(1).getByPlaceholder('Find...')).toHaveCount(0);
    await panels.nth(0).getByPlaceholder('Find...').press('Escape');

    await page.getByRole('tab').nth(1).click();
    await openSourceEditor(panels.nth(1));
    await page.keyboard.press(shortcut);
    await expect(panels.nth(1).getByPlaceholder('Find...')).toBeVisible();
    await expect(panels.nth(0).getByPlaceholder('Find...')).toHaveCount(0);
  });

  test('memory activates an existing normalized memory Tab without creating a duplicate', async ({ page }) => {
    const memoryTab = fileTab('memory', MEMORY_PATH);
    if (memoryTab.kind === 'file') memoryTab.state.treeVisible = true;
    await seedWorkspace(page, {
      open: false,
      tabs: [browserTab('browser', 'Browser 1'), memoryTab],
      activeTabId: 'browser',
    });
    await page.getByRole('button', { name: 'Right Workspace', exact: true }).click();
    await page.getByRole('button', { name: 'New Tab', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Memory', exact: true }).click();
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(2);
    await expect(page.getByRole('tab', { selected: true })).toContainText('Memory');
    await expect(page.locator('[data-preview-actions]')).toHaveCount(0);
    await expect(page.locator('[data-file-tree]')).toHaveCount(0);
    await expect(page.locator('[data-workspace-shared-panels]')).toHaveCount(1);
    await expect(page.locator('[data-workspace-shared-panels]')).toBeHidden();
  });

  test('external preview preserves the current file Tab', async ({ page }) => {
    await seedWorkspace(page, { tabs: [fileTab('file', '/repo/alpha.txt')], activeTabId: 'file' });
    const panel = visiblePanel(page);
    await openSourceEditor(panel);
    await panel.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('button', { name: 'Open in New Window', exact: true }).click();

    await expect.poll(async () => (await terminalMock(page)).previews.length).toBe(1);
    expect((await terminalMock(page)).previews[0][0]).toBe('/repo/alpha.txt');
    await expect(page.getByRole('tab')).toHaveCount(1);
    await expect(page.getByRole('tab', { selected: true })).toContainText('alpha.txt');
    await expect(panel.locator('.cm-content')).toBeVisible();
  });

  test('workspace snapshot serializes live state and restores it after reload', async ({ page }) => {
    await seedWorkspace(page);
    await createFileTab(page);
    await page.getByRole('treeitem', { name: /alpha\.txt/ }).click();
    await createTab(page, 'Browser');
    await page.getByRole('tab').filter({ hasText: 'alpha.txt' }).click();

    await expect.poll(async () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), WORKSPACE_KEY))
      .toMatchObject({
        version: 1,
        open: true,
        activeTabId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        tabs: [
          { kind: 'file', state: { currentPath: '/repo/alpha.txt' } },
          { kind: 'browser' },
        ],
      });

    await page.reload();
    await waitForPageReady(page);
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(2);
    await expect(page.getByRole('tab', { selected: true })).toContainText('alpha.txt');
    await expect(visiblePanel(page).locator('[data-workspace-file-tab]')).toBeVisible();
  });

  test('browser Back is cancelled when a file Tab has unsaved changes', async ({ page }) => {
    await seedWorkspace(page);
    await page.evaluate(({ key, snapshot }) => {
      localStorage.setItem(key, JSON.stringify(snapshot));
    }, {
      key: WORKSPACE_KEY,
      snapshot: {
        version: 1,
        open: true,
        tabs: [fileTab('file', '/repo/alpha.txt')],
        activeTabId: 'file',
        width: 640,
        fileTreeWidth: 240,
      },
    });
    await page.reload();
    await waitForPageReady(page);
    await page.evaluate(({ sessionId }) => {
      const state = window.history.state;
      window.history.pushState(state, '', `/chat/${sessionId}-previous`);
      window.history.pushState(state, '', `/chat/${sessionId}`);
    }, { sessionId: SESSION_ID });
    const panel = visiblePanel(page);
    await openSourceEditor(panel);
    const editor = panel.locator('.cm-content');
    await replaceEditorText(editor, 'must not be discarded');

    page.once('dialog', dialog => dialog.dismiss());
    await page.evaluate(() => window.history.back());
    await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_ID}$`));
    await expect(editor).toHaveText('must not be discarded');
    await expect(panel.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  });

  test('browser Forward is cancelled when a file Tab has unsaved changes', async ({ page }) => {
    await seedWorkspace(page);
    await page.evaluate(({ key, snapshot }) => {
      localStorage.setItem(key, JSON.stringify(snapshot));
    }, {
      key: WORKSPACE_KEY,
      snapshot: {
        version: 1,
        open: true,
        tabs: [fileTab('file', '/repo/alpha.txt')],
        activeTabId: 'file',
        width: 640,
        fileTreeWidth: 240,
      },
    });
    await page.reload();
    await waitForPageReady(page);
    await page.evaluate(({ sessionId }) => {
      const state = window.history.state;
      window.history.pushState(state, '', `/chat/${sessionId}-previous`);
      window.history.pushState(state, '', `/chat/${sessionId}`);
      window.history.pushState(state, '', `/chat/${sessionId}-next`);
      window.history.back();
    }, { sessionId: SESSION_ID });
    await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_ID}$`));
    const panel = visiblePanel(page);
    await openSourceEditor(panel);
    const editor = panel.locator('.cm-content');
    await replaceEditorText(editor, 'must survive Forward cancellation');

    page.once('dialog', dialog => dialog.dismiss());
    await page.evaluate(() => window.history.forward());
    await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_ID}$`));
    await expect(editor).toHaveText('must survive Forward cancellation');
    await expect(panel.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  });

  test('Settings navigation is cancelled before the route renders when a file Tab is dirty', async ({ page }) => {
    await seedWorkspace(page);
    await page.evaluate(({ key, snapshot }) => {
      localStorage.setItem(key, JSON.stringify(snapshot));
    }, {
      key: WORKSPACE_KEY,
      snapshot: {
        version: 1,
        open: true,
        tabs: [fileTab('file', '/repo/alpha.txt')],
        activeTabId: 'file',
        width: 640,
        fileTreeWidth: 240,
      },
    });
    await page.reload();
    await waitForPageReady(page);
    const panel = visiblePanel(page);
    await openSourceEditor(panel);
    const editor = panel.locator('.cm-content');
    await replaceEditorText(editor, 'must survive Settings cancellation');

    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByRole('button', { name: 'Settings', exact: true }).click();

    expect(pageErrors).toEqual([]);
    await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_ID}$`));
    await expect(editor).toBeVisible();
    await expect(editor).toHaveText('must survive Settings cancellation');
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toHaveCount(0);
  });

  test('accepted Settings navigation confirms once and commits the route', async ({ page }) => {
    await seedWorkspace(page);
    await page.evaluate(({ key, snapshot }) => {
      localStorage.setItem(key, JSON.stringify(snapshot));
    }, {
      key: WORKSPACE_KEY,
      snapshot: {
        version: 1,
        open: true,
        tabs: [fileTab('file', '/repo/alpha.txt')],
        activeTabId: 'file',
        width: 640,
        fileTreeWidth: 240,
      },
    });
    await page.reload();
    await waitForPageReady(page);
    await page.request.get('/settings', { timeout: 60_000 });
    const panel = visiblePanel(page);
    await openSourceEditor(panel);
    await replaceEditorText(panel.locator('.cm-content'), 'discard after confirmation');

    let dialogCount = 0;
    page.on('dialog', dialog => {
      dialogCount += 1;
      void dialog.accept();
    });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();

    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible({ timeout: 15_000 });
    expect(dialogCount).toBe(1);
  });

  test('internal Link click confirms once and keeps the dirty editor when rejected', async ({ page }) => {
    await seedWorkspace(page);
    await page.evaluate(({ key, snapshot }) => {
      localStorage.setItem(key, JSON.stringify(snapshot));
    }, {
      key: WORKSPACE_KEY,
      snapshot: {
        version: 1,
        open: true,
        tabs: [fileTab('file', '/repo/alpha.txt')],
        activeTabId: 'file',
        width: 640,
        fileTreeWidth: 240,
      },
    });
    await page.reload();
    await waitForPageReady(page);
    const panel = visiblePanel(page);
    await openSourceEditor(panel);
    const editor = panel.locator('.cm-content');
    await replaceEditorText(editor, 'must survive Link rejection');

    await page.getByRole('button', { name: 'Tools', exact: true }).click();
    const memoryLink = page.locator('a[href="/memory"]');
    await expect(memoryLink).toBeVisible();
    let dialogCount = 0;
    page.on('dialog', dialog => {
      dialogCount += 1;
      void dialog.dismiss();
    });
    await memoryLink.click();

    await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_ID}$`));
    await expect(editor).toBeVisible();
    await expect(editor).toHaveText('must survive Link rejection');
    expect(dialogCount).toBe(1);
  });

  test('composer Manage skills uses the facade and keeps the dirty editor when rejected', async ({ page }) => {
    await seedWorkspace(page);
    await page.route('**/api/skills?*', route => route.fulfill({
      json: { skills: [{ name: 'demo', description: 'Demo skill', source: 'installed' }] },
    }));
    await page.evaluate(({ key, snapshot }) => {
      localStorage.setItem(key, JSON.stringify(snapshot));
    }, {
      key: WORKSPACE_KEY,
      snapshot: {
        version: 1,
        open: true,
        tabs: [fileTab('file', '/repo/alpha.txt')],
        activeTabId: 'file',
        width: 640,
        fileTreeWidth: 240,
      },
    });
    await page.reload();
    await waitForPageReady(page);
    const panel = visiblePanel(page);
    await openSourceEditor(panel);
    const editor = panel.locator('.cm-content');
    await replaceEditorText(editor, 'must survive Manage skills rejection');

    await page.getByRole('button', { name: 'Skills', exact: true }).click();
    const manageSkills = page.getByRole('button', { name: 'Manage skills', exact: true });
    await expect(manageSkills).toBeVisible();
    let dialogCount = 0;
    page.on('dialog', dialog => {
      dialogCount += 1;
      void dialog.dismiss();
    });
    await manageSkills.click();

    await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_ID}$`));
    await expect(editor).toBeVisible();
    await expect(editor).toHaveText('must survive Manage skills rejection');
    await expect(manageSkills).toBeVisible();
    expect(dialogCount).toBe(1);
  });

  test('corrupt snapshot falls back to the closed launcher state', async ({ page }) => {
    await seedWorkspace(page, { open: false, rawSnapshot: '{not-json' });
    const workspace = page.locator('aside[aria-label="Right Workspace"]');
    await expect(workspace).toBeHidden();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+t' : 'Control+t');
    await expect(workspace).toBeVisible();
    await expect(page.getByRole('button', { name: 'Files', exact: true })).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(0);
  });
});
