import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';

let server: Server | undefined;
let url: string;
test.beforeAll(async () => {
  const styles = await postcss([tailwindcss()]).process(readFileSync('src/app/globals.css', 'utf8'), { from: 'src/app/globals.css' });
  const bundle = await build({ entryPoints: ['src/__tests__/fixtures/message-list.tsx'], bundle: true,
    platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, loader: { '.css': 'empty' } });
  const streamBundle = await build({ entryPoints: ['src/__tests__/fixtures/live-stream-renderer.tsx'], bundle: true,
    platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, loader: { '.css': 'empty' } });
  server = createServer((request, response) => {
    if (request.url === '/stream.js') {
      response.setHeader('Content-Type', 'text/javascript'); response.end(streamBundle.outputFiles[0].text);
    } else if (request.url === '/fixture.js') {
      response.setHeader('Content-Type', 'text/javascript'); response.end(bundle.outputFiles[0].text);
    } else if (request.url === '/fixture.css') {
      response.setHeader('Content-Type', 'text/css'); response.end(styles.css);
    } else if (request.url?.startsWith('/api/tasks')) {
      response.setHeader('Content-Type', 'application/json');
      const tasks = request.url.includes('session_id=fixture') ? [
        { id: 'todo-1', session_id: 'fixture', title: 'First task', status: 'completed', source: 'sdk', sort_order: 0, created_at: '', updated_at: '' },
        { id: 'todo-2', session_id: 'fixture', title: 'Second task', status: 'in_progress', source: 'sdk', sort_order: 1, created_at: '', updated_at: '' },
      ] : [];
      setTimeout(() => response.end(JSON.stringify({ tasks })), 500);
    } else if (request.url?.startsWith('/api/')) {
      response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ settings: { locale: 'en' } }));
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end(`<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script src="/${request.url === '/stream' ? 'stream' : 'fixture'}.js"></script></body></html>`);
    }
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => { if (server) await new Promise<void>(resolve => server!.close(() => resolve())); });

test('interrupted stream shows a durable error notice with or without received content', async ({ page }) => {
  await page.goto(`${url}/stream`);
  await page.waitForFunction(() => !!window.streamRendererFixture);
  await page.evaluate(() => window.streamRendererFixture.interrupt());
  await expect(page.getByRole('alert')).toContainText('Generation was interrupted');
  await page.reload();
  await page.waitForFunction(() => !!window.streamRendererFixture);
  await page.evaluate(() => window.streamRendererFixture.seed());
  const before = await page.evaluate(() => window.streamRendererFixture.document('fixture-a'));
  await page.evaluate(() => window.streamRendererFixture.interrupt());
  await expect(page.getByRole('alert')).toContainText('Generation was interrupted');
  expect(await page.evaluate(() => window.streamRendererFixture.document('fixture-a'))).toEqual(before);
  await expect(page.getByText(before.content.slice(-60).trim(), { exact: false }).first()).toBeVisible();
});

test('real MessageList mounts bounded history and highlights a previously unmounted search target', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await expect.poll(async () => errors.length ? errors : await page.locator('#msg-history-199').count()).toBe(1);
  await expect(page.locator('#msg-history-199')).toContainText('Message 199');
  await expect.poll(() => page.locator('[id^="msg-history-"][data-message-window="mounted"]').count()).toBeLessThan(40);
  await expect(page.locator('#msg-history-11')).toHaveAttribute('data-message-window', 'placeholder');
  await page.getByRole('button', { name: 'Find earlier message' }).click();
  await expect(page.locator('#msg-history-11')).toContainText('Message 11');
  await expect(page.locator('#msg-history-11 [data-session-search-highlight="current"]')).toHaveText('searchable');
  const geometry = await page.locator('#msg-history-11').evaluate(element => {
    const ancestors = [];
    for (let current: Element | null = element; current; current = current.parentElement) {
      const rect = current.getBoundingClientRect();
      ancestors.push({ className: current.className, top: rect.top, height: rect.height, scrollTop: current.scrollTop,
        overflow: getComputedStyle(current).overflowY });
    }
    return ancestors;
  });
  await expect(page.locator('#msg-history-11'), JSON.stringify(geometry)).toBeInViewport();
  expect(errors).toEqual([]);
  await page.screenshot({ path: info.outputPath('message-list-search.png') });
});

test('copy reads the complete model and is unaffected by windowed history', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => { Reflect.set(window, 'copiedFixtureText', text); },
    } });
  });
  await page.goto(url);
  await page.locator('#msg-history-198 button[title="Copy"]').click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'copiedFixtureText')))
    .toBe(`Message 198: complete searchable content.\n\n${'Paragraph for measured message layout. '.repeat(15)}`);
  await expect(page.locator('#msg-history-11')).toHaveAttribute('data-message-window', 'placeholder');
});

test('a completed session restores its cached process capsule on the first frame', async ({ page }) => {
  await page.goto(`${url}/todo-shift`);
  await expect(page.getByText('1 / 2', { exact: false })).toBeVisible();
  const emptyTodosLoaded = page.waitForResponse((response) => response.url().includes('/api/tasks?session_id=next-fixture'));
  await page.getByRole('button', { name: 'Switch session' }).click();
  await emptyTodosLoaded;
  await expect(page.getByText('1 / 2', { exact: false })).toHaveCount(0);
  await page.getByRole('button', { name: 'Return session' }).click();
  await expect(page.getByText('1 / 2', { exact: false })).toBeVisible({ timeout: 100 });
});

test('switching to a streaming session mounts its complete cached page without user scrolling', async ({ page }) => {
  await page.goto(url);
  const firstCommitState = await page.evaluate(() => {
    window.messageListFixture.switchSession('next-fixture');
    return document.querySelector('#active-stream-entry-process-active-reasoning')
      ?.getAttribute('data-message-window') ?? 'missing';
  });
  expect(firstCommitState).toBe('mounted');
  await expect(page.locator('#msg-next-history-19')).toContainText('Next session message 19');
  await expect(page.locator('[id^="msg-next-history-"][data-message-window="mounted"]')).toHaveCount(20);
  await expect(page.getByText('Active streaming response')).toBeVisible();
});

test('a switched streaming session shows its static answer when the stream completes', async ({ page }) => {
  await page.goto(url);
  await page.evaluate(() => {
    window.messageListFixture.switchSession('next-fixture');
    window.messageListFixture.switchSession('fixture');
    window.messageListFixture.switchSession('next-fixture');
    window.messageListFixture.completeStream();
  });
  await expect(page.getByText('Completed static response')).toBeVisible();
});

test('switching to a just-completed session mounts the latest page plus its local tail', async ({ page }) => {
  await page.goto(url);
  await page.getByRole('button', { name: 'Switch completed session' }).click();
  await expect(page.locator('#msg-completed-history-21')).toContainText('Recently completed message 21');
  await expect(page.locator('[id^="msg-completed-history-"][data-message-window="mounted"]')).toHaveCount(20);
  await expect(page.locator('#msg-completed-history-2')).toContainText('Recently completed message 2');
});

test('four generation documents retain large background output without publishing or committing background content', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${url}/stream`);
  await page.waitForFunction(() => !!window.streamRendererFixture);
  await page.evaluate(() => window.streamRendererFixture.seed());
  const animation = await page.locator('.stream-char').evaluateAll(nodes => ({
    nodes: nodes.length, characters: nodes.reduce((sum, node) => sum + (node.textContent?.length ?? 0), 0),
  }));
  expect(animation.characters).toBeGreaterThan(100);
  expect(animation.nodes).toBeLessThan(animation.characters * 0.65);
  const before = await page.evaluate(() => window.streamRendererFixture.metrics());
  await page.evaluate(() => window.streamRendererFixture.background());
  const after = await page.evaluate(() => window.streamRendererFixture.metrics());
  expect(after.publications).toBe(before.publications);
  expect(after.commits).toBe(before.commits);
  expect(after.maxFrameBytes).toBeLessThanOrEqual(64 * 1024);
  await page.evaluate(() => window.streamRendererFixture.permission());
  expect(await page.evaluate(() => window.streamRendererFixture.metrics())).toMatchObject({ notifications: 1, acknowledgements: 2 });
  const cachedPaintMs = await page.evaluate(() => window.streamRendererFixture.select('fixture-b'));
  await expect(page.getByText('background 29', { exact: false })).toBeVisible();
  expect(errors).toEqual([]);
  await info.attach('renderer-metrics', { body: JSON.stringify({ before, after, cachedPaintMs }), contentType: 'application/json' });
  console.info('renderer-metrics', JSON.stringify({ before, after, cachedPaintMs }));
  expect(cachedPaintMs).toBeLessThanOrEqual(50);
  const largeSessionPaintMs = await page.evaluate(() => window.streamRendererFixture.select('fixture-d'));
  console.info('large-session-paint-ms', largeSessionPaintMs);
  expect(largeSessionPaintMs).toBeLessThanOrEqual(50);
  const large = await page.evaluate(() => window.streamRendererFixture.document('fixture-d'));
  expect(large.toolOutputLength).toBe(10 * 1024 * 1024);
  expect(large.appliedSeq).toBe(large.expectedSeq);
  await page.evaluate(() => window.streamRendererFixture.dispose());
});
