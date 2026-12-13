import { test, expect, type Page } from '@playwright/test';
import { waitForPageReady } from '../helpers';

const SESSION_ID = 'test-session';
const WORKSPACE_KEY = `zerone:right-workspace:${SESSION_ID}`;

async function seedWorkspace(
  page: Page,
  layout: { width?: number; fileTreeWidth?: number; open?: boolean } = {},
) {
  const open = layout.open ?? true;
  await page.addInitScript(({ key, width, fileTreeWidth, open }) => {
    localStorage.setItem(key, JSON.stringify({
      version: 1,
      open,
      tabs: [],
      activeTabId: null,
      width,
      fileTreeWidth,
      previewWidth: 400,
    }));
  }, { key: WORKSPACE_KEY, width: layout.width ?? 640, fileTreeWidth: layout.fileTreeWidth ?? 240, open });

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
  await page.route('**/api/files?*', route => route.fulfill({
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
    return route.fulfill({ json: { preview: { path, type: 'unsupported', mimeType: 'text/plain' } } });
  });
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

async function createFileTab(page: Page) {
  const launcher = page.getByRole('button', { name: 'Files', exact: true });
  if (await launcher.isVisible().catch(() => false)) {
    await launcher.click();
  } else {
    await page.getByRole('button', { name: 'New Tab', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Files', exact: true }).click();
  }
  await expect(page.locator('[role="tabpanel"]:visible [data-file-tree]')).toBeVisible();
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
    await expect(page.locator('[data-workspace-shared-panels]')).toHaveCount(0);

    await page.getByRole('tab').nth(0).click();
    await expect(page.locator('[data-workspace-shared-panels]')).toBeVisible();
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
});
