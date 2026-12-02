import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import type { Message } from '../../types';

let server: Server | undefined;
let url: string;
test.beforeAll(async () => {
  const bundle = await build({
    entryPoints: ['src/__tests__/fixtures/pending-input-navigation.tsx'], bundle: true,
    platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, loader: { '.css': 'empty' },
    plugins: [{ name: 'isolate-history-navigation', setup(builder) {
      builder.onResolve({ filter: /^@\/components\/chat\/ChatView$/ }, () => ({ path: resolve('src/__tests__/fixtures/pending-input-navigation-view.tsx') }));
      builder.onResolve({ filter: /^(?:@\/components\/(?:chat\/(?:ChatToolbar|ChatFilePanel|SessionTodoPanel|SessionGitPanel|LegacyArchivePanel)|project\/FileTree|layout\/panels\/PreviewPanel)|.*live-stream\/browser-runtime)$/ }, args => ({ path: args.path, namespace: 'fixture-stub' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture-stub' }, () => ({ contents: `
        export const ChatToolbar = () => null; export const ChatFilePanel = () => null;
        export const SessionTodoPanel = () => null; export const SessionGitPanel = () => null;
        export const FileTree = () => null; export const PreviewPanel = () => null;
        export const LegacyArchivePanel = () => null;
        export const resetLiveSession = () => {}; export const refreshLiveSession = () => {};
        export const subscribeLiveSession = () => () => {};
      `, loader: 'js' }));
    } }],
  });
  server = createServer((request, response) => {
    if (request.url === '/fixture.js') {
      response.setHeader('Content-Type', 'text/javascript'); response.end(bundle.outputFiles[0].text);
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<!doctype html><html><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
    }
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => {
  if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
});

function message(id: string, sessionId: string, role: Message['role'], content: string): Message {
  return { id, session_id: sessionId, role, content, created_at: '2026-12-01T10:00:00.000Z' };
}
async function setup(page: Page, options: { delayStart?: boolean; failStart?: boolean; previousHello?: boolean; previousError?: boolean } = {}) {
  let finishStart: (() => void) | undefined;
  const startGate = options.delayStart ? new Promise<void>(resolve => { finishStart = resolve; }) : Promise.resolve();
  let completed = false;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const parsed = new URL(request.url());
    if (parsed.pathname === '/api/chat') {
      await startGate;
      await route.fulfill({ status: options.failStart ? 409 : 200, json: options.failStart ? { code: 'SESSION_BUSY', error: 'busy' } : { success: true } });
      return;
    }
    const match = parsed.pathname.match(/^\/api\/chat\/sessions\/([AB])(\/messages)?$/);
    if (match) {
      const id = match[1];
      if (!match[2]) {
        await route.fulfill({ json: { session: { id, title: `Chat ${id}`, permission_profile: 'default' } } }); return;
      }
      const previous = message(`${id}-previous`, id, options.previousError && id === 'A' ? 'error' : 'assistant', `Previous ${id}`);
      const prior = options.previousHello && id === 'A' ? [message('A-previous-user', 'A', 'user', '你好'), previous] : [previous];
      const exact = [message('A-user-durable', 'A', 'user', '你好'), message('A-answer-durable', 'A', 'assistant', 'Answer A')];
      if (parsed.searchParams.get('generationId') === 'generation-previous') {
        await route.fulfill({ json: { messages: prior, proof: { sessionId: 'A', generationId: 'generation-previous', commitToken: 'commit-previous', committedThroughSeq: 2 } } }); return;
      }
      if (parsed.searchParams.has('generationId')) {
        await route.fulfill({ json: { messages: exact, proof: { sessionId: 'A', generationId: 'generation-A', commitToken: 'commit-A', committedThroughSeq: 2 } } }); return;
      }
      await route.fulfill({ json: { messages: completed && id === 'A' ? [...prior, ...exact] : prior, hasMore: false } }); return;
    }
    await route.fulfill({ json: {} });
  });
  await page.goto(url);
  await expect(page.getByTestId('chat-A')).toBeVisible();
  return { releaseStart: () => finishStart?.(), reconcilePrevious: async () => {
    await page.evaluate(async () => Reflect.get(window, 'fixtureReconcile')({ sessionId: 'A', generationId: 'generation-previous',
      commitToken: 'commit-previous', committedThroughSeq: 2 }));
  }, complete: async () => {
    completed = true;
    await page.evaluate(async () => { await Reflect.get(window, 'fixtureReconcile')(); });
  } };
}
async function navigate(page: Page, id: 'A' | 'B') {
  await page.getByRole('button', { name: `Open ${id}`, exact: true }).click();
  await expect(page.getByTestId(`chat-${id}`)).toBeVisible();
}

for (const delayStart of [false, true]) {
  test(`uncommitted user input survives navigation ${delayStart ? 'before' : 'after'} POST acceptance`, async ({ page }) => {
    const controls = await setup(page, { delayStart });
    await page.getByRole('button', { name: 'Send hello' }).click();
    await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(1);
    if (delayStart) expect(await page.evaluate(() => Reflect.get(window, 'fixtureSessionUpdates'))).toBe(0);
    else await expect.poll(() => page.evaluate(() => Reflect.get(window, 'fixtureSessionUpdates'))).toBe(1);
    await navigate(page, 'B');
    await expect(page.getByText('你好', { exact: true })).toHaveCount(0);
    await navigate(page, 'A');
    await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(1);
    controls.releaseStart();
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'fixtureSessionUpdates'))).toBe(1);
    await controls.complete();
    await controls.complete(); // A repeated proof must not duplicate the user echo.
    await navigate(page, 'B'); await navigate(page, 'A');
    await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(1);
    await expect(page.getByText('Answer A', { exact: true })).toHaveCount(1);
  });
}


test('the next identical question survives old history and becomes one new durable message', async ({ page }) => {
  const controls = await setup(page, { previousHello: true });
  await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Send hello' }).click();
  await expect(page.getByText('你好', { exact: true })).toHaveCount(2);
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(2);
  await controls.complete(); await controls.complete();
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Answer A', { exact: true })).toHaveCount(1);
});

test('a rejected POST removes its optimistic input after navigating back to a remounted view', async ({ page }) => {
  const controls = await setup(page, { delayStart: true, failStart: true });
  await page.getByRole('button', { name: 'Send hello' }).click();
  await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(1);
  controls.releaseStart();
  await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'fixtureCache')('A')?.messages.some((item: Message) => item.role === 'user'))).toBe(false);
  expect(await page.evaluate(() => Reflect.get(window, 'fixtureSessionUpdates'))).toBe(0);
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByText('你好', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Previous A', { exact: true })).toHaveCount(1);
});


test('an identical question after a failed turn is not mistaken for that older user message', async ({ page }) => {
  const controls = await setup(page, { previousHello: true, previousError: true });
  await page.getByRole('button', { name: 'Send hello' }).click();
  await expect(page.getByText('你好', { exact: true })).toHaveCount(2);
  await controls.reconcilePrevious(); // The old round's late proof cannot acknowledge this new input.
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(2);
  await controls.complete(); await controls.complete();
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(2);
});

test('pending input survives opening more conversations than the cache capacity', async ({ page }) => {
  await setup(page, { delayStart: true });
  await page.getByRole('button', { name: 'Send hello' }).click();
  await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
  await navigate(page, 'B');
  await page.evaluate(() => Reflect.get(window, 'fixtureFillCache')());
  await navigate(page, 'A');
  await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(1);
});

test('an older visible history page does not let a cached failed-turn question acknowledge the new input', async ({ page }) => {
  const controls = await setup(page, { delayStart: true, previousHello: true, previousError: true });
  await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Show older history' }).click();
  await expect(page.getByText('Older search result', { exact: true })).toHaveCount(1);
  await expect(page.getByText('你好', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, 'fixtureCache')('A')?.messages
    .some((item: Message) => item.id === 'A-previous-user'))).toBe(true);
  await page.getByRole('button', { name: 'Send hello' }).click();
  await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
  await controls.reconcilePrevious();
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(2);
  controls.releaseStart();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'fixtureSessionUpdates'))).toBe(1);
  await controls.complete(); await controls.complete();
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByTestId('chat-A').getByText('你好', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Answer A', { exact: true })).toHaveCount(1);
});
