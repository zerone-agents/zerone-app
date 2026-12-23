import { test, expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';
import type { ProviderModelGroup } from '../../types';

const newChatProviderGroups = [{
  provider_id: 'provider',
  provider_name: 'Provider',
  models: [{ value: 'model', selectionId: 'model', label: 'Model' }],
}] satisfies ProviderModelGroup[];

let server: Server | undefined;
let url: string;
test.beforeAll(async () => {
  // Tailwind compilation and the real-page bundle are expensive on cold parallel workers.
  test.setTimeout(120_000);
  const css = await postcss([tailwindcss()]).process(await readFile('src/app/globals.css', 'utf8'),
    { from: resolve('src/app/globals.css') });
  const bundle = await build({
    entryPoints: ['src/__tests__/fixtures/session-input-continuity.tsx'], bundle: true,
    platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, loader: { '.css': 'empty' },
    plugins: [{ name: 'isolate-session-input-shell', setup(builder) {
      // Keep the real page, ChatView, MessageInput and their lifecycle/state hooks.
      builder.onResolve({ filter: /^(?:next\/navigation|@\/components\/(?:chat\/(?:SessionTodoPanel|SessionGitPanel|LegacyArchivePanel)|project\/FileTree|layout\/panels\/PreviewPanel)|\.\/(?:MessageList|FolderPicker|PermissionPrompt|UserQuestionPanel|SessionTodoCapsule)|.*live-stream\/browser-runtime|@\/lib\/runtime-websocket-client)$/ }, args => ({ path: args.path, namespace: 'input-shell' }));
      builder.onLoad({ filter: /.*/, namespace: 'input-shell' }, () => ({ contents: `
        const params = new URLSearchParams(window.location.search);
        const router = { push() {}, replace(href) {
          const replacements = Reflect.get(window, 'fixtureReplacements') ?? [];
          Reflect.set(window, 'fixtureReplacements', [...replacements, href]);
          window.history.replaceState({}, '', href);
          for (const key of [...params.keys()]) params.delete(key);
          for (const [key, value] of new URL(href, window.location.href).searchParams) params.append(key, value);
        } };
        export const useSearchParams = () => params; export const useRouter = () => router;
        export const useSelectedLayoutSegment = () => window.location.pathname.match(/^\\/chat\\/([^/]+)/)?.[1] ?? null;
        export const SessionTodoPanel = () => null; export const SessionGitPanel = () => null;
        export const FileTree = () => null; export const PreviewPanel = () => null;
        export const LegacyArchivePanel = ({ renderHeader }) => renderHeader(null); export const FolderPicker = () => null;
        export const PermissionPrompt = () => null; export const UserQuestionPanel = () => null;
        export const SessionTodoCapsule = () => null;
        export const MessageList = ({ sessionId, messages }) => <div data-testid={'messages-' + sessionId}>
          {messages.map(message => <div key={message.id} id={'msg-' + message.id}>{message.content}</div>)}
        </div>;
        export const resetLiveSession = () => {}; export const refreshLiveSession = () => {};
        export const subscribeLiveSession = () => () => {}; export const setLiveForeground = () => {};
        export const getRuntimeWebSocketConnectionState = () => 'connected';
        export const subscribeRuntimeWebSocketConnection = () => () => {};
      `, loader: 'jsx', resolveDir: process.cwd() }));
    } }],
  });
  server = createServer((request, response) => {
    if (request.url === '/fixture.css') {
      response.setHeader('Content-Type', 'text/css'); response.end(css.css); return;
    }
    response.setHeader('Content-Type', request.url === '/fixture.js' ? 'text/javascript' : 'text/html');
    response.end(request.url === '/fixture.js' ? bundle.outputFiles[0].text
      : '<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"><style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => { if (server) await new Promise<void>(resolve => server!.close(() => resolve())); });

async function setup(page: Page, options: {
  targetMessage?: string;
  blockInitialHistory?: boolean;
  newChat?: boolean;
  blockNewChatConfig?: boolean;
  installClock?: boolean;
} = {}) {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const sends: Array<{ session_id: string; provider_id: string; content: string }> = [];
  const renames: Array<{ sessionId: string; title: string }> = [];
  const historyFailures = new Set<string>();
  const metadataFailures = new Set<string>();
  const aroundRequests: string[] = [];
  const isNewChat = options.newChat === true || options.blockNewChatConfig === true;
  let blockedSession: string | undefined = options.blockInitialHistory ? 'A' : undefined;
  let release = () => {};
  let historyRequested = false;
  let gate = options.blockInitialHistory ? new Promise<void>(resolve => { release = resolve; }) : Promise.resolve();
  let releaseNewChatConfig = () => {};
  let newChatConfigRequested = false;
  const newChatConfigGate = options.blockNewChatConfig
    ? new Promise<void>(resolve => { releaseNewChatConfig = resolve; })
    : Promise.resolve();
  await page.route('**/api/**', async route => {
    const parsed = new URL(route.request().url());
    if (parsed.pathname === '/api/chat') {
      sends.push(route.request().postDataJSON());
      await route.fulfill({ json: { sessionId: sends.at(-1)?.session_id, started: true } }); return;
    }
    if (isNewChat && parsed.pathname === '/api/providers/models') {
      newChatConfigRequested = true;
      await newChatConfigGate;
      await route.fulfill({ json: { groups: newChatProviderGroups } }); return;
    }
    if (isNewChat && parsed.pathname === '/api/providers/options' && parsed.searchParams.get('providerId') === '__global__') {
      await route.fulfill({ json: { options: {
        default_model_provider: 'provider', default_model: 'model', default_model_selection_id: 'model',
      } } }); return;
    }
    if (parsed.pathname === '/api/draft' && route.request().method() === 'GET') {
      await route.fulfill({ json: { draft: `Draft ${parsed.searchParams.get('sessionId')}` } }); return;
    }
    const match = parsed.pathname.match(/^\/api\/chat\/sessions\/([AB])(\/messages)?$/);
    if (match) {
      const id = match[1];
      if (!match[2]) {
        if (route.request().method() === 'PATCH') {
          const body = route.request().postDataJSON();
          if (typeof body.title === 'string') renames.push({ sessionId: id, title: body.title });
          await route.fulfill({ json: {} }); return;
        }
        if (metadataFailures.has(id)) { await route.fulfill({ status: 503, json: {} }); return; }
        await route.fulfill({ json: { session: { id, title: `Chat ${id}`, model: 'sonnet', provider_id: `provider-${id}`,
          permission_profile: 'default', working_directory: '/same-project' } } }); return;
      }
      const around = parsed.searchParams.get('around');
      if (around) {
        aroundRequests.push(around);
        await route.fulfill({ json: { messages: [{ id: around, session_id: id, role: 'assistant', content: 'Located old message', created_at: '2026-12-01T09:00:00.000Z' }], hasMore: false } }); return;
      }
      if (id === blockedSession) { historyRequested = true; await gate; }
      if (historyFailures.has(id)) { await route.fulfill({ status: 503, json: { error: 'temporarily unavailable' } }); return; }
      await route.fulfill({ json: { messages: [], hasMore: false } }); return;
    }
    await route.fulfill({ json: {} });
  });
  if (options.installClock) {
    await page.clock.install({ time: '2026-01-01T00:00:00' });
    await page.clock.pauseAt('2026-01-01T00:00:00');
  }
  await page.goto(options.targetMessage
    ? `${url}/chat/A?message=${encodeURIComponent(options.targetMessage)}`
    : isNewChat ? `${url}/chat` : `${url}/chat/A`);
  await expect(page.locator('[data-chat-composer] textarea')).toBeVisible();
  return {
    block: (id: string) => { blockedSession = id; historyRequested = false; gate = new Promise<void>(resolve => { release = resolve; }); },
    requested: () => historyRequested,
    release: () => release(),
    newChatConfigRequested: () => newChatConfigRequested,
    releaseNewChatConfig: () => releaseNewChatConfig(),
    fail: (id: string, fail: boolean) => { if (fail) historyFailures.add(id); else historyFailures.delete(id); },
    failMetadata: (id: string, fail: boolean) => { if (fail) metadataFailures.add(id); else metadataFailures.delete(id); },
    sends,
    pageErrors,
    aroundRequests,
    renames,
  };
}

test('switching sessions focuses the composer input after history becomes ready', async ({ page }) => {
  const controls = await setup(page);
  await page.clock.install();
  controls.block('B');
  await page.getByRole('link', { name: 'Session B', exact: true }).click();
  await expect.poll(controls.requested).toBe(true);
  const composer = page.locator('[data-chat-composer] textarea');
  await expect(composer).toBeDisabled();
  await page.clock.runFor(100);
  await expect(composer).toBeDisabled();
  controls.release();
  await expect(composer).toBeEnabled();
  await page.clock.runFor(100);
  await expect(composer).toBeFocused();
  expect(controls.pageErrors).toEqual([]);
});

test('the default model shows only its name and the selected menu checkmark', async ({ page }) => {
  await setup(page, { newChat: true });
  const composer = page.locator('[data-chat-composer]');
  const trigger = composer.getByRole('button', { name: /^Model/ });
  await expect(trigger).toHaveText('Model');
  await trigger.click();
  await expect(composer.getByRole('button', { name: /Model.*✓/ })).toHaveText(/^\s*Model\s*✓\s*$/);
});

test('Relaxed applies directly and Full Access still requires confirmation', async ({ page }) => {
  await setup(page, { newChat: true });
  const composer = page.locator('[data-chat-composer]');
  const trigger = (name: string) => composer.getByRole('button', { name, exact: true })
    .and(page.locator('[aria-haspopup="dialog"]'));
  const dialog = page.getByRole('alertdialog');
  await trigger('Default').click();
  await page.getByRole('button', { name: /^Relaxed/ }).click();
  await expect(trigger('Relaxed')).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(trigger('Relaxed')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await trigger('Relaxed').click();
  await page.getByRole('button', { name: /^Full Access/ }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Full Access' }).click();
  await expect(trigger('Full Access')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('new chat readiness does not steal focus from another control', async ({ page }) => {
  const controls = await setup(page, { blockNewChatConfig: true });
  await expect.poll(controls.newChatConfigRequested).toBe(true);
  await page.clock.install();

  const composer = page.locator('[data-chat-composer] textarea');
  const sentinel = page.getByTestId('focus-sentinel');
  await expect(composer).toBeDisabled();
  await sentinel.focus();
  await expect(sentinel).toBeFocused();

  await page.clock.runFor(100);
  await expect(sentinel).toBeFocused();

  controls.releaseNewChatConfig();
  await expect(composer).toBeEnabled();
  await page.clock.runFor(100);
  await expect(sentinel).toBeFocused();
  expect(controls.pageErrors).toEqual([]);
});

test('new chat immediate readiness does not steal focus from another control', async ({ page }) => {
  const controls = await setup(page, { newChat: true, installClock: true });

  const composer = page.locator('[data-chat-composer] textarea');
  const sentinel = page.getByTestId('focus-sentinel');
  await expect(composer).toBeEnabled();
  await sentinel.focus();
  await expect(sentinel).toBeFocused();

  await page.clock.runFor(100);
  await expect(sentinel).toBeFocused();
  expect(controls.pageErrors).toEqual([]);
});

test('the composer stays visible while loading an uncached conversation', async ({ page }) => {
  const controls = await setup(page);
  const composer = page.locator('[data-chat-composer] textarea');
  const beforeSwitchBounds = await page.locator('[data-chat-composer]').boundingBox();
  controls.block('B');
  await page.getByRole('button', { name: 'Open B', exact: true }).click();
  await expect.poll(controls.requested).toBe(true);
  await expect(composer).toBeVisible();
  await expect(composer).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Skills', exact: true })).toBeDisabled();
  expect(controls.sends).toEqual([]);
  const inputWhileLoading = await composer.elementHandle();
  const loadingBounds = await page.locator('[data-chat-composer]').boundingBox();
  expect(loadingBounds!.y).toBeCloseTo(beforeSwitchBounds!.y, 0);
  expect(loadingBounds!.height).toBeCloseTo(beforeSwitchBounds!.height, 0);
  const statusBounds = await page.getByRole('status').boundingBox();
  expect(statusBounds!.width).toBeCloseTo(loadingBounds!.width, 0);
  controls.release();
  await expect(composer).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Skills', exact: true })).toBeEnabled();
  expect(await inputWhileLoading!.evaluate(element => element.isConnected)).toBe(true);
  const readyBounds = await page.locator('[data-chat-composer]').boundingBox();
  expect(readyBounds!.y).toBeCloseTo(loadingBounds!.y, 0);
  expect(readyBounds!.height).toBeCloseTo(loadingBounds!.height, 0);
  await composer.fill('Send to B');
  await composer.press('Enter');
  await expect.poll(() => controls.sends.length).toBe(1);
  expect(controls.sends[0]).toMatchObject({ session_id: 'B', provider_id: 'provider-B', content: 'Send to B' });
  expect(controls.pageErrors).toEqual([]);
});

test('message deep link waits for history readiness before loading and consuming its target', async ({ page }) => {
  const controls = await setup(page, { targetMessage: 'old', blockInitialHistory: true });
  await expect.poll(controls.requested).toBe(true);
  const composer = page.locator('[data-chat-composer] textarea');
  await expect(composer).toBeDisabled();
  expect(controls.aroundRequests).toEqual([]);
  expect(new URL(page.url()).searchParams.get('message')).toBe('old');
  expect(await page.evaluate(() => Reflect.get(window, 'fixtureReplacements') ?? [])).toEqual([]);

  controls.release();
  await expect(composer).toBeEnabled();
  await expect.poll(() => controls.aroundRequests).toEqual(['old']);
  await expect(page.locator('#msg-old')).toHaveText('Located old message');
  await expect.poll(() => new URL(page.url()).searchParams.has('message')).toBe(false);
  expect(await page.evaluate(() => Reflect.get(window, 'fixtureReplacements'))).toEqual(['/chat/A']);
  expect(controls.pageErrors).toEqual([]);
});

test('successful history cannot enable sending when session metadata failed', async ({ page }) => {
  const controls = await setup(page);
  controls.failMetadata('B', true);
  await page.getByRole('button', { name: 'Open B', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  const composer = page.locator('[data-chat-composer] textarea');
  await expect(composer).toBeVisible();
  await expect(composer).toBeDisabled();
  await expect(composer).toHaveValue('Draft B');
  const failedInput = await composer.elementHandle();
  await composer.evaluate(element => element.closest('form')!.requestSubmit());
  expect(controls.sends).toEqual([]);
  controls.failMetadata('B', false);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(composer).toBeEnabled();
  expect(await failedInput!.evaluate(element => element.isConnected)).toBe(true);
  await composer.press('Enter');
  await expect.poll(() => controls.sends.length).toBe(1);
  expect(controls.sends[0]).toMatchObject({ session_id: 'B', provider_id: 'provider-B', content: 'Draft B' });
  expect(controls.pageErrors).toEqual([]);
});

test('cached conversation revalidation does not remove the composer', async ({ page }) => {
  const controls = await setup(page);
  await page.getByRole('button', { name: 'Open B', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'fixtureCache')('B')?.sessionInfo?.title)).toBe('Chat B');
  await expect(page.locator('[data-chat-composer] textarea')).toBeVisible();
  controls.block('A');
  await page.getByRole('button', { name: 'Open A', exact: true }).click();
  await expect.poll(controls.requested).toBe(true);
  const composer = page.locator('[data-chat-composer] textarea');
  await expect(composer).toBeVisible();
  await expect(composer).toBeDisabled();
  expect(controls.sends).toEqual([]);
  const inputWhileLoading = await composer.elementHandle();
  controls.release();
  await expect(composer).toBeEnabled();
  expect(await inputWhileLoading!.evaluate(element => element.isConnected)).toBe(true);
  expect(controls.pageErrors).toEqual([]);
});

test('an uncached conversation cannot rename the previous session while loading or after failure', async ({ page }) => {
  const controls = await setup(page);
  await expect(page.getByRole('heading', { name: 'Chat A', exact: true })).toBeVisible();
  const header = page.locator('[data-chat-toolbar]');
  const readyHeaderBounds = await header.boundingBox();
  const readyComposerBounds = await page.locator('[data-chat-composer]').boundingBox();
  expect(readyHeaderBounds!.height).toBe(44);

  controls.block('B'); controls.fail('B', true);
  await page.getByRole('button', { name: 'Open B', exact: true }).click();
  await expect.poll(controls.requested).toBe(true);
  await expect(page.getByRole('button', { name: 'Rename chat', exact: true })).toHaveCount(0);
  await page.keyboard.press('Control+e');
  await expect(page.getByRole('textbox')).toHaveCount(1);
  const loadingHeaderBounds = await header.boundingBox();
  const loadingComposerBounds = await page.locator('[data-chat-composer]').boundingBox();
  expect(loadingHeaderBounds!.height).toBe(readyHeaderBounds!.height);
  expect(loadingComposerBounds!.y).toBeCloseTo(readyComposerBounds!.y, 0);

  controls.release();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rename chat', exact: true })).toHaveCount(0);
  await page.keyboard.press('Control+e');
  await expect(page.getByRole('textbox')).toHaveCount(1);
  expect(controls.renames).toEqual([]);
  const failedHeaderBounds = await header.boundingBox();
  expect(failedHeaderBounds!.height).toBe(readyHeaderBounds!.height);

  controls.fail('B', false);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Chat B', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Rename chat', exact: true }).click();
  const titleInput = page.locator('input').filter({ visible: true });
  await expect(titleInput).toHaveValue('Chat B');
  await titleInput.fill('Renamed B');
  await titleInput.press('Enter');
  await expect.poll(() => controls.renames).toEqual([{ sessionId: 'B', title: 'Renamed B' }]);
  await expect(page.getByRole('heading', { name: 'Renamed B', exact: true })).toBeVisible();
  const recoveredHeaderBounds = await header.boundingBox();
  const recoveredComposerBounds = await page.locator('[data-chat-composer]').boundingBox();
  expect(recoveredHeaderBounds!.height).toBe(readyHeaderBounds!.height);
  expect(recoveredComposerBounds!.y).toBeCloseTo(readyComposerBounds!.y, 0);
  expect(controls.pageErrors).toEqual([]);
});

test('history failure and retry keep the composer mounted and cannot send until history is ready', async ({ page }) => {
  const controls = await setup(page);
  controls.block('B'); controls.fail('B', true);
  await page.getByRole('button', { name: 'Open B', exact: true }).click();
  await expect.poll(controls.requested).toBe(true);
  const composer = page.locator('[data-chat-composer] textarea');
  await expect(composer).toBeVisible();
  await expect(composer).toHaveValue('Draft B');
  await expect(composer).toBeDisabled();
  const inputWhileLoading = await composer.elementHandle();
  // Exercise the submission handler even though the UI prevents normal sending.
  await composer.evaluate(element => element.closest('form')!.requestSubmit());
  controls.release();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(composer).toBeVisible();
  await expect(composer).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Skills', exact: true })).toBeDisabled();
  await composer.evaluate(element => element.closest('form')!.requestSubmit());
  expect(controls.sends).toEqual([]);
  expect(await inputWhileLoading!.evaluate(element => element.isConnected)).toBe(true);

  controls.fail('B', false); controls.block('B');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(controls.requested).toBe(true);
  await expect(composer).toBeDisabled();
  await expect(composer).toHaveValue('Draft B');
  controls.release();
  await expect(composer).toBeEnabled();
  expect(await inputWhileLoading!.evaluate(element => element.isConnected)).toBe(true);
  await expect(composer).toHaveValue('Draft B');
  await composer.press('Enter');
  await expect.poll(() => controls.sends.length).toBe(1);
  expect(controls.sends[0]).toMatchObject({ session_id: 'B', provider_id: 'provider-B', content: 'Draft B' });
  expect(controls.pageErrors).toEqual([]);
});
