import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';

let server: Server | undefined;
let url: string;
test.beforeAll(async () => {
  const bundle = await build({
    entryPoints: ['src/__tests__/fixtures/session-tree-navigation.tsx'], bundle: true,
    platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, loader: { '.css': 'empty' },
    plugins: [{ name: 'isolate-session-tree-navigation', setup(builder) {
      // Real page, ChatFilePanel, FileTree and DirectoryGroupContent; only unrelated panels and transport are stubs.
      builder.onResolve({ filter: /^(?:next\/navigation|@\/components\/(?:chat\/(?:ChatView|ChatToolbar|SessionTodoPanel|SessionGitPanel|LegacyArchivePanel)|layout\/panels\/PreviewPanel)|@\/lib\/runtime-websocket-client)$/ }, args => ({ path: args.path, namespace: 'tree-shell' }));
      builder.onLoad({ filter: /.*/, namespace: 'tree-shell' }, () => ({ contents: `
        export const ChatView = ({ sessionId, historyReady }) => <div data-testid="loaded-chat" data-session={sessionId} data-ready={historyReady !== false} />;
        export const ChatToolbar = () => null; export const SessionTodoPanel = () => null;
        export const SessionGitPanel = () => null; export const LegacyArchivePanel = () => null;
        export const PreviewPanel = () => null;
        export const subscribeFilesystemRuntime = () => () => {};
        export const useSelectedLayoutSegment = () => Reflect.get(window, 'fixtureSelectedSegment');
      `, loader: 'jsx', resolveDir: process.cwd() }));
    } }],
  });
  server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/fixture.js' ? 'text/javascript' : 'text/html');
    response.end(request.url === '/fixture.js' ? bundle.outputFiles[0].text
      : '<!doctype html><html><head><style>.overflow-auto:has(>[role="tree"]){height:160px;overflow:auto}[role="treeitem"]{min-height:24px}</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => { if (server) await new Promise<void>(resolve => server!.close(() => resolve())); });

async function setup(page: Page, delayNextSession = false) {
  const reads: string[] = [];
  let releaseNextSession = () => {};
  const nextSessionGate = delayNextSession ? new Promise<void>(resolve => { releaseNextSession = resolve; }) : Promise.resolve();
  await page.route('**/api/**', async route => {
    const parsed = new URL(route.request().url());
    const match = parsed.pathname.match(/^\/api\/chat\/sessions\/([ABC])(\/messages)?$/);
    if (match) {
      const id = match[1];
      if (id === 'B') await nextSessionGate;
      const directory = id === 'C' ? '/project/other' : '/project/shared';
      await route.fulfill({ json: match[2] ? { messages: [], hasMore: false }
        : { session: { id, title: id, working_directory: directory, permission_profile: 'default' } } });
      return;
    }
    if (parsed.pathname === '/api/files') {
      const directory = parsed.searchParams.get('dir')!;
      reads.push(directory);
      await route.fulfill({ json: { tree: directory.endsWith('other')
        ? [{ name: 'other.txt', path: `${directory}/other.txt`, type: 'file' }]
        : [{ name: 'keep.txt', path: `${directory}/keep.txt`, type: 'file' },
          { name: 'keep-folder', path: `${directory}/keep-folder`, type: 'directory', loaded: true,
            children: Array.from({ length: 30 }, (_, index) => ({ name: `keep-${index}.txt`,
              path: `${directory}/keep-folder/keep-${index}.txt`, type: 'file' })) }] } });
      return;
    }
    await route.fulfill({ json: {} });
  });
  await page.goto(url);
  await expect(page.getByTestId('loaded-chat')).toHaveAttribute('data-session', 'A');
  await expect(page.getByTestId('loaded-chat')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByText('keep.txt', { exact: true })).toHaveCount(1);
  return { reads, releaseNextSession };
}

test('same-project route changes preserve the file-tree DOM, filter and loaded directory', async ({ page }) => {
  const { reads, releaseNextSession } = await setup(page, true);
  const filter = page.getByPlaceholder('Filter files...');
  await filter.fill('keep');
  await page.getByRole('button', { name: 'keep-folder', exact: true }).click();
  await expect(page.getByText('keep-29.txt', { exact: true })).toBeVisible();
  const scroller = page.getByRole('tree').locator('..');
  await scroller.evaluate(element => { element.scrollTop = 80; Reflect.set(window, 'originalTreeScroller', element); });
  expect(await scroller.evaluate(element => element.scrollTop)).toBe(80);
  await filter.evaluate(element => Reflect.set(window, 'originalTreeFilter', element));
  const initialReads = reads.filter(directory => directory === '/project/shared').length;
  await page.getByRole('button', { name: 'Open B', exact: true }).click();
  await expect(page.getByTestId('loaded-chat')).toHaveAttribute('data-session', 'B');
  await expect(page.getByTestId('loaded-chat')).toHaveAttribute('data-ready', 'false');
  expect(await filter.evaluate(element => element === Reflect.get(window, 'originalTreeFilter'))).toBe(true);
  await expect(filter).toHaveValue('keep');
  expect(await scroller.evaluate(element => element.scrollTop)).toBe(80);
  expect(reads.filter(directory => directory === '/project/shared').length).toBe(initialReads);
  releaseNextSession();
  await expect(page.getByTestId('loaded-chat')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByText('keep.txt', { exact: true })).toHaveCount(1);
  expect.soft(await filter.evaluate(element => element === Reflect.get(window, 'originalTreeFilter'))).toBe(true);
  await expect.soft(filter).toHaveValue('keep');
  expect.soft(await scroller.evaluate(element => element === Reflect.get(window, 'originalTreeScroller'))).toBe(true);
  expect.soft(await scroller.evaluate(element => element.scrollTop)).toBe(80);
  await expect.soft(page.getByText('keep-29.txt', { exact: true })).toBeVisible();
  expect.soft(reads.filter(directory => directory === '/project/shared').length).toBe(initialReads);
});

test('switching projects replaces the directory contents', async ({ page }) => {
  await setup(page);
  await page.getByPlaceholder('Filter files...').fill('keep');
  await page.getByRole('button', { name: 'Open C', exact: true }).click();
  await expect(page.getByTestId('loaded-chat')).toHaveAttribute('data-session', 'C');
  await expect(page.getByText('other.txt', { exact: true })).toHaveCount(1);
  await expect(page.getByText('keep.txt', { exact: true })).toHaveCount(0);
  await expect(page.getByPlaceholder('Filter files...')).toHaveValue('');
});
