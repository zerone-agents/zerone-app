import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { resolve } from 'node:path';
import type { Message } from '../../types';

let server: Server | undefined;
let url: string;
test.beforeAll(async () => {
  const bundle = await build({
    entryPoints: ['src/__tests__/fixtures/rollback-pending-navigation.tsx'], bundle: true,
    platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, loader: { '.css': 'empty' },
    plugins: [{ name: 'isolate-rollback-navigation-shell', setup(builder) {
      // ChatSessionPage, ChatView, rollback callback, send/subscription hooks and cache are real.
      builder.onResolve({ filter: /^\.\/(?:MessageList|MessageInput)$/ }, () => ({ path: resolve('src/__tests__/fixtures/rollback-pending-navigation-controls.tsx') }));
      builder.onResolve({ filter: /^(?:next\/navigation|@\/components\/(?:chat\/(?:ChatToolbar|ChatFilePanel|SessionTodoPanel|SessionGitPanel|LegacyArchivePanel)|project\/FileTree|layout\/panels\/PreviewPanel)|\.\/(?:FolderPicker|PermissionPrompt|UserQuestionPanel|SessionTodoCapsule)|.*live-stream\/browser-runtime|@\/lib\/runtime-websocket-client)$/ }, args => ({ path: args.path, namespace: 'rollback-shell' }));
      builder.onLoad({ filter: /.*/, namespace: 'rollback-shell' }, () => ({ contents: `
        const params = new URLSearchParams(); const router = { push() {}, replace() {} };
        export const useSearchParams = () => params; export const useRouter = () => router;
        export const ChatToolbar = () => null; export const ChatFilePanel = () => null;
        export const SessionTodoPanel = () => null; export const SessionGitPanel = () => null;
        export const FileTree = () => null; export const PreviewPanel = () => null;
        export const LegacyArchivePanel = () => null; export const FolderPicker = () => null;
        export const PermissionPrompt = () => null; export const UserQuestionPanel = () => null;
        export const SessionTodoCapsule = () => null;
        export const resetLiveSession = () => {}; export const refreshLiveSession = () => {};
        export const subscribeLiveSession = () => () => {}; export const setLiveForeground = () => {};
        export const getRuntimeWebSocketConnectionState = () => 'connected';
        export const subscribeRuntimeWebSocketConnection = () => () => {};
      `, loader: 'js' }));
    } }],
  });
  server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/fixture.js' ? 'text/javascript' : 'text/html');
    response.end(request.url === '/fixture.js' ? bundle.outputFiles[0].text
      : '<!doctype html><html><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => { if (server) await new Promise<void>(resolve => server!.close(() => resolve())); });

function message(id: string, role: Message['role'], content: string): Message {
  return { id, session_id: 'A', role, content, created_at: '2026-12-01T10:00:00.000Z' };
}
async function setup(page: Page, options: { delayStart: boolean; failStart?: boolean; retainedHello?: boolean }) {
  let releaseStart = () => {};
  const startGate = options.delayStart ? new Promise<void>(resolve => { releaseStart = resolve; }) : Promise.resolve();
  let rolledBack = false;
  let completed = false;
  let accepted = false;
  const retained = [message('retained-user', 'user', options.retainedHello ? '你好' : 'Keep this question'), message('retained-answer', 'assistant', 'Keep this answer')];
  const removed = [message('removed-user', 'user', 'Remove this question'), message('removed-answer', 'assistant', 'Remove this answer')];
  const exact = [message('new-user', 'user', '你好'), message('new-answer', 'assistant', 'New answer')];
  await page.route('**/api/**', async route => {
    const parsed = new URL(route.request().url());
    if (parsed.pathname === '/api/chat/sessions/A/rollback') {
      rolledBack = true; await route.fulfill({ json: { success: true } }); return;
    }
    if (parsed.pathname === '/api/chat') {
      await startGate; accepted = !options.failStart;
      await route.fulfill({ status: options.failStart ? 409 : 200,
        json: options.failStart ? { code: 'SESSION_BUSY', error: 'busy' } : { sessionId: 'A', started: true } }); return;
    }
    const match = parsed.pathname.match(/^\/api\/chat\/sessions\/([AB])(\/messages)?$/);
    if (match) {
      const id = match[1];
      if (!match[2]) { await route.fulfill({ json: { session: { id, title: `Chat ${id}`, permission_profile: 'default' } } }); return; }
      if (parsed.searchParams.get('generationId') === 'generation-previous') {
        await route.fulfill({ json: { messages: retained, proof: { sessionId: 'A', generationId: 'generation-previous', commitToken: 'commit-previous', committedThroughSeq: 2 } } }); return;
      }
      if (parsed.searchParams.has('generationId')) {
        await route.fulfill({ json: { messages: exact, proof: { sessionId: 'A', generationId: 'generation-A', commitToken: 'commit-A', committedThroughSeq: 2 } } }); return;
      }
      await route.fulfill({ json: { messages: id === 'B' ? [{ ...message('b', 'assistant', 'Other conversation'), session_id: 'B' }]
        : [...retained, ...(rolledBack ? [] : removed), ...(completed ? exact : [])], hasMore: false } }); return;
    }
    await route.fulfill({ json: {} });
  });
  await page.goto(url);
  await expect(page.getByTestId('chat-A')).toBeVisible();
  await expect(page.getByText('Remove this answer', { exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Rollback last turn' }).click();
  await expect(page.getByText('Remove this answer', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Keep this answer', { exact: true })).toHaveCount(1);
  expect(await page.evaluate(() => Reflect.get(window, 'fixtureCache')('A'))).toBeUndefined();
  return { releaseStart, accepted: () => accepted, reconcilePrevious: async () => {
    await page.evaluate(async () => Reflect.get(window, 'fixtureReconcile')({ sessionId: 'A', generationId: 'generation-previous', commitToken: 'commit-previous', committedThroughSeq: 2 }));
  }, complete: async () => {
    completed = true; await page.evaluate(async () => Reflect.get(window, 'fixtureReconcile')());
  } };
}
async function navigate(page: Page, id: 'A' | 'B') {
  await page.getByRole('button', { name: `Open ${id}`, exact: true }).click();
  await expect(page.getByTestId(`chat-${id}`)).toBeVisible();
}

for (const delayStart of [false, true]) {
  test(`input sent after rollback survives navigation ${delayStart ? 'before' : 'after'} POST acceptance`, async ({ page }) => {
    const controls = await setup(page, { delayStart });
    await page.getByRole('button', { name: 'Send hello' }).click();
    await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
    if (!delayStart) await expect.poll(controls.accepted).toBe(true);
    await navigate(page, 'B');
    await expect(page.getByText('你好', { exact: true })).toHaveCount(0);
    await navigate(page, 'A');
    await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
    await expect(page.getByText('Remove this answer', { exact: true })).toHaveCount(0);
    controls.releaseStart(); await expect.poll(controls.accepted).toBe(true);
    await controls.complete(); await controls.complete();
    await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
    await expect(page.getByText('New answer', { exact: true })).toHaveCount(1);
    await navigate(page, 'B'); await navigate(page, 'A');
    await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
    await expect(page.getByText('Remove this question', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Remove this answer', { exact: true })).toHaveCount(0);
  });
}

test('a rejected post-rollback input is removed from a remounted conversation', async ({ page }) => {
  const controls = await setup(page, { delayStart: true, failStart: true });
  await page.getByRole('button', { name: 'Send hello' }).click();
  await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
  controls.releaseStart();
  await expect(page.getByText('你好', { exact: true })).toHaveCount(0);
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByText('你好', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Keep this answer', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Remove this answer', { exact: true })).toHaveCount(0);
});

test('an identical retained question and its late proof cannot consume the post-rollback input', async ({ page }) => {
  const controls = await setup(page, { delayStart: true, retainedHello: true });
  await expect(page.getByText('你好', { exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Send hello' }).click();
  await expect(page.getByText('你好', { exact: true })).toHaveCount(2);
  await controls.reconcilePrevious();
  await expect(page.getByText('你好', { exact: true })).toHaveCount(2);
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByText('你好', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Remove this answer', { exact: true })).toHaveCount(0);
  controls.releaseStart(); await expect.poll(controls.accepted).toBe(true);
  await controls.complete(); await controls.complete();
  await navigate(page, 'B'); await navigate(page, 'A');
  await expect(page.getByText('你好', { exact: true })).toHaveCount(2);
  await expect(page.getByText('New answer', { exact: true })).toHaveCount(1);
});
