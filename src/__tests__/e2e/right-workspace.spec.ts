import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForPageReady } from '../helpers';
import type { WorkspaceSnapshot, WorkspaceTab } from '../../lib/workspace/types';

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
  width?: number;
  fileTreeWidth?: number;
  open?: boolean;
  tabs?: WorkspaceTab[];
  activeTabId?: string | null;
  terminalAvailable?: boolean;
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
    fileTreeWidth: options.fileTreeWidth ?? 240,
    previewWidth: 400,
  };
  await page.addInitScript(({ key, snapshot, rawSnapshot, terminalAvailable }) => {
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
      versions: { platform: 'linux' },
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
  });

  await page.route('**/api/settings/app', route => route.fulfill({
    json: { settings: { locale: 'en', show_todo_capsule: 'false' } },
  }));
  await page.route(`**/api/chat/sessions/${SESSION_ID}`, route => route.fulfill({
    json: {
      session: {
        id: SESSION_ID,
        title: 'Workspace fixture',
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
  await page.route('**/api/git/status?*', route => route.fulfill({
    json: {
      isRepo: true,
      branch: 'main',
      localBranches: ['main'],
      detached: false,
      dirty: true,
      changedFiles: [{ path: 'alpha.txt', status: 'M', additions: 1, deletions: 0 }],
      ahead: 0,
      behind: 0,
      hasUpstream: true,
      recentCommits: [],
    },
  }));
  await page.route('**/api/git/diff?*', route => {
    const path = new URL(route.request().url()).searchParams.get('path') ?? 'alpha.txt';
    return route.fulfill({
      json: {
        path,
        status: 'M',
        diff: 'diff --git a/alpha.txt b/alpha.txt\n--- a/alpha.txt\n+++ b/alpha.txt\n@@ -1 +1 @@\n-old\n+new\n',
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

async function createTab(page: Page, kind: 'Files' | 'Browser' | 'Terminal') {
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

function visiblePanel(page: Page): Locator {
  return page.locator('[role="tabpanel"]:visible');
}

async function replaceEditorText(editor: Locator, text: string) {
  await editor.click();
  await editor.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await editor.press('Backspace');
  await editor.pressSequentially(text);
}

async function openSourceEditor(panel: Locator) {
  const header = panel.getByRole('button', { name: 'Save', exact: true }).locator('..');
  const iconButtons = header.locator('button').filter({ has: panel.page().locator('svg') });
  await expect(iconButtons).toHaveCount(6);
  await iconButtons.nth(0).click();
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

test.describe('Right workspace @workspace', () => {
  test.beforeEach(async ({ page }) => {
    await seedWorkspace(page);
  });

  test('seeded open workspace shows the launcher', async ({ page }) => {
    await expect(page.getByRole('button', { name: 'Files', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Browser', exact: true })).toBeVisible();
  });

  test('creates a file Tab and shows its file tree', async ({ page }) => {
    await createFileTab(page);
    await expect(page.getByRole('tab')).toHaveCount(1);
    await expect(page.getByPlaceholder('Filter files...')).toBeVisible();
    await expect(page.getByRole('treeitem', { name: /alpha\.txt/ })).toBeVisible();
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
    await expect(panels.nth(1).locator('[data-file-tree]')).toHaveCount(0);

    await tabs.nth(0).click();
    await expect(panels.nth(0).locator('[data-file-tree]')).toBeVisible();
    await expect(panels.nth(1)).toBeHidden();

    await tabs.nth(1).click();
    await expect(panels.nth(1).locator('[data-file-tree]')).toHaveCount(0);
    await expect(panels.nth(0)).toBeHidden();
    await expect(panels.nth(0).locator('[data-file-tree]')).toHaveCount(1);
  });

  test('opens a Git diff in the active file Tab', async ({ page }) => {
    await createFileTab(page);
    const shared = page.locator('[data-workspace-shared-panels]');
    await expect(shared).toBeVisible();
    await shared.getByRole('button', { name: /alpha\.txt/ }).click();
    await expect(page.getByRole('tab')).toContainText('diff');
    await expect(page.getByRole('tab')).toHaveCount(1);
  });

  test('shows shared Git and Todo only for an active file Tab', async ({ page }) => {
    await createFileTab(page);
    const shared = page.locator('[data-workspace-shared-panels]');
    await expect(shared).toBeVisible();
    await expect(shared).toContainText('main');
    await expect(shared).toContainText('Fixture task');

    await page.getByRole('button', { name: 'New Tab', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
    await expect(page.locator('[data-workspace-shared-panels]')).toHaveCount(1);
    await expect(page.locator('[data-workspace-shared-panels]')).toBeHidden();
    await expect(page.locator('[data-workspace-shared-panels]')).toHaveAttribute('aria-hidden', 'true');
    expect(await page.locator('[data-workspace-shared-panels]').evaluate(element => (element as HTMLElement).inert)).toBe(true);

    await page.getByRole('tab').nth(0).click();
    await expect(page.locator('[data-workspace-shared-panels]')).toBeVisible();
    await expect(page.locator('[data-workspace-shared-panels]')).toHaveCount(1);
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

test.describe('Right workspace responsive file tree @workspace', () => {
  test('overlays a wide tree that leaves less than the 280px preview minimum', async ({ page }) => {
    await seedWorkspace(page, { width: 600, fileTreeWidth: 360 });
    await createFileTab(page);
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toHaveCSS('width', '600px');
    await expect(page.locator('[role="tabpanel"]:visible [data-file-tree]')).toHaveAttribute('data-tree-overlay', 'true');
  });

  test('keeps a narrow tree inline when 280px remains for the preview', async ({ page }) => {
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
    await expect(page.getByRole('button', { name: 'Browser', exact: true }))
      .toHaveAccessibleDescription('A placeholder for future web preview and Agent browsing');
    await expect(page.getByRole('button', { name: 'Terminal', exact: true }))
      .toHaveAccessibleDescription('Open a terminal in this session');
    await expect(page.getByRole('button', { name: 'Fullscreen', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Collapse workspace', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Restore', exact: true })).toBeVisible();
  });
});

test.describe('Right workspace Tab lifecycle @workspace', () => {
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
    await seedWorkspace(page, {
      open: false,
      tabs: [browserTab('browser', 'Browser 1'), fileTab('memory', MEMORY_PATH)],
      activeTabId: 'browser',
    });
    await page.getByRole('button', { name: 'Workspace Memory', exact: true }).click();
    await expect(page.locator('aside[aria-label="Right Workspace"]')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(2);
    await expect(page.getByRole('tab', { selected: true })).toContainText('abc.md');
  });

  test('external preview preserves the current file Tab', async ({ page }) => {
    await seedWorkspace(page, { tabs: [fileTab('file', '/repo/alpha.txt')], activeTabId: 'file' });
    const panel = visiblePanel(page);
    await openSourceEditor(panel);
    const header = panel.getByRole('button', { name: 'Save', exact: true }).locator('..');
    await header.locator('button').filter({ has: page.locator('svg') }).nth(-2).click();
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
        previewWidth: 400,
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
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/chat/${SESSION_ID}$`));
    await expect(editor).toHaveText('must not be discarded');
    await expect(panel.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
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
