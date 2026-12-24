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
      // Keep the real page, ChatView, MessageList, MessageInput and their lifecycle/state hooks.
      builder.onResolve({ filter: /^(?:next\/navigation|@\/components\/(?:chat\/(?:SessionTodoPanel|SessionGitPanel|LegacyArchivePanel)|project\/FileTree|layout\/panels\/PreviewPanel)|\.\/(?:FolderPicker|PermissionPrompt|UserQuestionPanel|SessionTodoCapsule)|.*live-stream\/browser-runtime|@\/lib\/runtime-websocket-client)$/ }, args => ({ path: args.path, namespace: 'input-shell' }));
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
  recoveredInput?: string;
  checkpointed?: boolean;
  hasAttachments?: boolean;
} = {}) {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const sends: Array<{ session_id: string; provider_id: string; content: string; clientMessageId: string }> = [];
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
    if (parsed.pathname === '/api/skills') {
      await route.fulfill({ json: { skills: [{ name: 'proofread', skillSourceId: 'original' }] } }); return;
    }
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
      await route.fulfill({ json: { draft: options.recoveredInput ? '' : `Draft ${parsed.searchParams.get('sessionId')}` } }); return;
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
      const messages = options.recoveredInput && id === 'A' ? [
        options.checkpointed ? { id: 'sdk-record', role: 'user', content: options.recoveredInput,
          _clientMessageId: 'temp-1', sdk_message_id: 'sdk-user',
          sources: [{ sessionId: 'sdk', branchId: 'main', messageId: 'sdk-user', recordId: 'sdk-record' }] }
        : { id: 'recovery:1', role: 'user', content: options.recoveredInput,
          _recoveredInput: { clientMessageId: 'temp-1', hasAttachments: options.hasAttachments } },
        { id: 'error-1', role: 'error', content: 'Stream interrupted' },
        { id: 'next', role: 'user', content: '继续' },
        { id: 'answer', role: 'assistant', content: '已完成' },
      ].map((message, i) => ({ ...message, session_id: id, created_at: `2026-01-01T09:00:0${i}.000Z` })) : [];
      await route.fulfill({ json: { messages, hasMore: false } }); return;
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

async function setupRecovery(page: Page, withFile = false) {
  const file = { id: 'f', type: 'text/plain', name: 'sample.txt', size: 5, filePath: '/repo/sample.txt' };
  const blocks = withFile
    ? [{ type: 'skill', name: 'proofread', skillSourceId: 'original' }, { type: 'text', text: `<!--files:${JSON.stringify([file])}-->原始指令` }]
    : [{ type: 'text', text: '原始指令' }];
  const { sends } = await setup(page, { recoveredInput: JSON.stringify(blocks), hasAttachments: withFile || undefined });
  const input = page.locator('[data-chat-composer] textarea');
  await expect(input).toBeEnabled();
  return { sends, input, restore: page.getByRole('button', { name: 'Restore to input' }) };
}

test('interrupted input stays in its session; restoring it does not send until confirmed', async ({ page }) => {
  const { sends, input, restore } = await setupRecovery(page);
  await expect(page.getByText('原始指令', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Kept locally, not saved to the conversation.')).toBeVisible();
  await expect(page.getByText('Stream interrupted')).toBeVisible();
  await expect(page.getByTitle('Rollback to here')).toHaveCount(0);
  await page.getByRole('button', { name: 'Open B', exact: true }).click();
  await expect(restore).toHaveCount(0);
  await page.getByRole('button', { name: 'Open A', exact: true }).click();
  await expect(input).toBeEnabled();
  await expect(page.locator('[id^="msg-"]')).toHaveText([/原始指令/, /Stream interrupted/, /继续/, /已完成/]);
  await restore.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('原始指令');
  expect(sends).toEqual([]);
  await input.press('Enter');
  await expect.poll(() => sends).toMatchObject([{
    session_id: 'A', content: '原始指令', clientMessageId: expect.stringMatching(/^temp-[a-f0-9-]{36}$/),
  }]);
});

test('a saved interrupted send survives navigation without a restore action or automatic resend', async ({ page }) => {
  const { sends } = await setup(page, { recoveredInput: '原始指令', checkpointed: true });
  const messages = page.locator('[id^="msg-"]');
  const expected = [/原始指令/, /Stream interrupted/, /继续/, /已完成/];
  await expect(messages).toHaveText(expected);
  await page.getByRole('button', { name: 'Open B', exact: true }).click();
  await expect(messages).toHaveCount(0);
  await page.getByRole('button', { name: 'Open A', exact: true }).click();
  await expect(messages).toHaveText(expected);
  await expect(page.getByRole('button', { name: 'Restore to input' })).toHaveCount(0);
  await expect(page.getByText('Kept locally, not saved to the conversation.')).toHaveCount(0);
  expect(sends).toEqual([]);
});

async function confirmRollback(page: Page) {
  const message = page.locator('#msg-sdk-record');
  await message.hover();
  await message.getByTitle('Rollback to here').click();
  await message.getByRole('button', { name: 'Confirm rollback' }).click();
}

async function rollbackSavedInput(page: Page, content: string) {
  await page.route('**/api/chat/rollback', route => route.fulfill({ json: {
    success: true, deletedCount: 3, promptToRestore: content, filesChanged: false,
  } }));
  await page.route('**/api/chat/sessions/A/messages?*', route => route.fulfill({ json: { messages: [], hasMore: false } }));
  await confirmRollback(page);
  await expect(page.locator('#msg-sdk-record')).toHaveCount(0);
}

test('rollback preserves a draft and lets the user retry after clearing it', async ({ page }) => {
  const { sends } = await setup(page, { recoveredInput: '原始指令', checkpointed: true });
  const input = page.locator('[data-chat-composer] textarea');
  await input.fill('尚未发送的草稿');
  let commits = 0;
  await page.route('**/api/chat/rollback', route => {
    if (!route.request().postDataJSON().dryRun) commits++;
    return route.fulfill({ json: { success: true, deletedCount: 3, promptToRestore: '原始指令', filesChanged: false } });
  });
  await page.route('**/api/chat/sessions/A/messages?*', route => route.fulfill({ json: { messages: [], hasMore: false } }));
  await confirmRollback(page);
  await expect(page.getByText('Send or clear your current draft before restoring this message.')).toBeVisible();
  await expect(input).toHaveValue('尚未发送的草稿');
  expect(commits).toBe(0);
  await input.fill('');
  await confirmRollback(page);
  await expect(input).toHaveValue('原始指令');
  await expect(page.locator('#msg-sdk-record')).toHaveCount(0);
  expect(commits).toBe(1);
  expect(sends).toEqual([]);
});

test('delayed rollback keeps the old branch out of the next send and the session cache', async ({ page }) => {
  const { sends } = await setup(page, { recoveredInput: '旧指令', checkpointed: true });
  const input = page.locator('[data-chat-composer] textarea');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let committed = false;
  await page.route('**/api/chat/rollback', async route => {
    if (!route.request().postDataJSON().dryRun) {
      committed = true;
      await gate;
    }
    await route.fulfill({ json: { success: true, promptToRestore: '旧指令', deletedCount: 3 } });
  });
  let refreshes = 0;
  await page.route('**/api/chat/sessions/A/messages?*', async route => {
    refreshes++;
    await route.fulfill({ json: { messages: [], hasMore: false } });
  });
  await confirmRollback(page);
  await expect.poll(() => committed).toBe(true);
  await expect(input).toBeDisabled();
  await page.keyboard.type('blocked');
  await page.keyboard.press('Enter');
  release();
  await expect.poll(() => refreshes).toBeGreaterThan(0);
  await expect(page.locator('#msg-sdk-record')).toHaveCount(0);
  await expect(input).toHaveValue('旧指令');
  expect(sends).toEqual([]);
  await input.fill('新指令');
  await input.press('Enter');
  await expect.poll(() => sends).toMatchObject([{ session_id: 'A', content: '新指令' }]);
  await page.getByRole('button', { name: 'Open B', exact: true }).click();
  await expect(page.locator('[id^="msg-"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Open A', exact: true }).click();
  await expect(page.locator('[id^="msg-"]')).toHaveText([/新指令/]);
  expect(await page.evaluate(() => Reflect.get(window, 'fixtureCache')('A').messages))
    .toMatchObject([{ role: 'user', content: expect.stringContaining('新指令') }]);
  expect(sends).toHaveLength(1);
});

test('switching away during rollback keeps only that session locked and restores its prompt on return', async ({ page }) => {
  const { sends } = await setup(page, { recoveredInput: '原始指令', checkpointed: true });
  const input = page.locator('[data-chat-composer] textarea');
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let posted = false;
  await page.route('**/api/chat/rollback', async route => {
    if (!route.request().postDataJSON().dryRun) {
      posted = true;
      await gate;
    }
    await route.fulfill({ json: { success: true, promptToRestore: '原始指令', deletedCount: 3 } });
  });
  await confirmRollback(page);
  await expect.poll(() => posted).toBe(true);
  await page.getByRole('button', { name: 'Open B', exact: true }).click();
  await expect(page.locator('#msg-sdk-record')).toHaveCount(0);
  await expect(input).toBeEnabled();
  await input.fill('B 的草稿');
  await page.getByRole('button', { name: 'Open A', exact: true }).click();
  await expect(input).toHaveValue('');
  await page.route('**/api/chat/sessions/A/messages?*', route => route.fulfill({ json: { messages: [], hasMore: false } }));
  release();
  await expect(input).toHaveValue('原始指令');
  await expect(input).toBeEnabled();
  await expect(page.locator('[id^="msg-"]')).toHaveCount(0);
  expect(sends).toEqual([]);
});

async function prepareRollbackRetry(page: Page, content: string) {
  const { sends, pageErrors } = await setup(page, { recoveredInput: content, checkpointed: true });
  const input = page.locator('[data-chat-composer] textarea');
  await page.route('**/api/chat/rollback', route => route.fulfill({
    json: { success: true, promptToRestore: content, deletedCount: 3 },
  }));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/chat/sessions/A/messages?*', async route => {
    await gate;
    await route.fulfill({ json: { messages: [], hasMore: false } });
  });
  const refreshing = page.waitForRequest('**/api/chat/sessions/A/messages?*');
  await confirmRollback(page);
  await refreshing;
  await expect(input).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('restore-input', { detail: '新草稿' })));
  await expect(input).toHaveValue('新草稿');
  release();
  const retry = page.getByRole('button', { name: 'Restore to input' });
  await expect(retry).toBeEnabled();
  await expect(input).toHaveValue('新草稿');
  await input.fill('');
  return { input, retry, sends, pageErrors };
}

test('a draft arriving during a rollback can be cleared before retrying the original input', async ({ page }) => {
  const { input, retry, sends } = await prepareRollbackRetry(page, '原始指令');
  await retry.click();
  await expect(input).toHaveValue('原始指令');
  await expect(retry).toHaveCount(0);
  expect(sends).toEqual([]);
});

function strippedImageMessage(text: string) {
  const file = { id: 'old', name: 'old.png', type: 'image/png', size: 3145728, filePath: '/repo/old.png' };
  return JSON.stringify([
    { type: 'text', text: '[Image: image/png, 3.0MB — removed to fit request size limit]' },
    { type: 'text', text: `[User attached image: /repo/old.png (old.png)]\n\n<!--files:${JSON.stringify([file])}-->${text}` },
  ]);
}

async function delayImageRead(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const imagePath = '**/api/files/raw?path=%2Frepo%2Fold.png*';
  await page.route(imagePath, async route => {
    await gate;
    await route.fulfill({
      contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
    });
  });
  return { reading: page.waitForRequest(imagePath), release };
}

test('discarding a rollback retry prevents a late image and prompt from returning', async ({ page }) => {
  const { input, retry, sends, pageErrors } = await prepareRollbackRetry(page, strippedImageMessage('原始指令'));
  const { reading, release } = await delayImageRead(page);
  await retry.click();
  const request = await reading;
  await page.getByRole('button', { name: 'Discard rolled-back message' }).click();
  await expect(retry).toHaveCount(0);
  release();
  // Wait for either cancellation or the delayed response, then let Chromium paint.
  await (await request.response())?.finished();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await input.inputValue()).toBe('');
  await expect(page.locator('[data-chat-composer]').getByAltText('old.png')).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await expect(page.getByText('Some attachments could not be restored. Please add them again.')).toHaveCount(0);
  await input.fill('仅发送新草稿');
  await input.press('Enter');
  await expect.poll(() => sends).toMatchObject([{ content: '仅发送新草稿' }]);
  expect(sends[0]).not.toHaveProperty('files');
  expect(pageErrors).toEqual([]);
});

test('a committed rollback cannot leave the old branch visible when the history refresh fails', async ({ page }) => {
  const { sends } = await setup(page, { recoveredInput: '原始指令', checkpointed: true });
  await page.route('**/api/chat/rollback', route => route.fulfill({
    json: { success: true, promptToRestore: '原始指令', deletedCount: 3 },
  }));
  await page.route('**/api/chat/sessions/A/messages?*', route => route.fulfill({ status: 503, json: {} }));
  await confirmRollback(page);
  const input = page.locator('[data-chat-composer] textarea');
  await expect(input).toHaveValue('原始指令');
  await expect(page.locator('[id^="msg-"]')).toHaveCount(0);
  await expect(input).toBeDisabled();
  expect(await page.evaluate(() => Reflect.get(window, 'fixtureCache')('A'))).toBeUndefined();
  await page.route('**/api/chat/sessions/A/messages?*', route => route.fulfill({ json: { messages: [], hasMore: false } }));
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue('原始指令');
  await expect(page.locator('[id^="msg-"]')).toHaveCount(0);
  expect(sends).toEqual([]);
});

test('a rejected rollback leaves history intact and unlocks the composer', async ({ page }) => {
  const { sends } = await setup(page, { recoveredInput: '原始指令', checkpointed: true });
  await page.route('**/api/chat/rollback', route => route.request().postDataJSON().dryRun
    ? route.fulfill({ json: { success: true, deletedCount: 3 } })
    : route.fulfill({ status: 409, json: { success: false } }));
  await confirmRollback(page);
  const input = page.locator('[data-chat-composer] textarea');
  await expect(page.getByTitle('Rollback to here')).toBeEnabled();
  await expect(input).toHaveValue('');
  await expect(page.locator('#msg-sdk-record')).toContainText('原始指令');
  await input.fill('继续');
  await input.press('Enter');
  await expect.poll(() => sends).toMatchObject([{ session_id: 'A', content: '继续' }]);
});

test('an SDK-stripped image retains its instruction and attachment through display, copy and rollback', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => { Reflect.set(window, 'copiedUserText', text); },
    } });
  });
  const content = strippedImageMessage('第一轮指令');
  const { sends } = await setup(page, { recoveredInput: content, checkpointed: true });
  const message = page.locator('#msg-sdk-record');
  await expect(message).toContainText('第一轮指令');
  await expect(message).not.toContainText('removed to fit request size limit');
  await expect(message.getByAltText('old.png')).toHaveAttribute('src', '/api/files/raw?path=%2Frepo%2Fold.png');
  await message.hover();
  await message.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'copiedUserText'))).toBe('第一轮指令');

  const { reading, release } = await delayImageRead(page);
  await rollbackSavedInput(page, content);
  await reading;
  const composer = page.locator('[data-chat-composer]');
  await expect(composer.locator('textarea')).toBeDisabled();
  await expect(composer.locator('textarea')).toHaveValue('');
  release();
  await expect(composer.locator('textarea')).toBeEnabled();
  await expect(composer.locator('textarea')).toHaveValue('第一轮指令');
  await expect(composer.getByAltText('old.png')).toHaveCount(1);
  expect(sends).toEqual([]);
});

test('rollback leaves an example attachment marker in plain text and never loads its file', async ({ page }) => {
  const content = '说明 <!--files:[{"id":"demo","name":"demo.png","type":"image/png","size":1,"filePath":"/repo/demo.png"}]--> 的含义';
  const fileReads: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/files/')) fileReads.push(request.url()); });
  await setup(page, { recoveredInput: content, checkpointed: true });
  await rollbackSavedInput(page, content);
  await expect(page.locator('[data-chat-composer] textarea')).toHaveValue(content);
  expect(fileReads).toEqual([]);
});

test('restoring never replaces draft text or inserts a second copy', async ({ page }) => {
  const { sends, input, restore } = await setupRecovery(page);
  await input.fill('已编辑的草稿');
  await restore.click();
  await expect(input).toHaveValue('已编辑的草稿');
  await expect(page.getByText('Send or clear your current draft before restoring this message.')).toBeVisible();
  await input.fill('');
  await restore.dblclick();
  await expect(input).toHaveValue('原始指令');
  expect(sends).toEqual([]);
});

test('restore brings back the skill and attachment once without submitting', async ({ page }) => {
  const { sends, input, restore } = await setupRecovery(page, true);
  const composer = page.locator('[data-chat-composer]');
  await restore.dblclick();
  await expect(input).toHaveValue('原始指令');
  await expect(composer.getByText('Skill: proofread')).toHaveCount(1);
  await expect(composer.getByText('sample.txt')).toHaveCount(1);
  expect(sends).toEqual([]);
  await input.press('Enter');
  await expect.poll(() => sends).toMatchObject([{
    session_id: 'A', content: '原始指令', files: [{ name: 'sample.txt' }], skillSourceId: 'original', userPromptAppend: expect.stringContaining('proofread'),
  }]);
});

test('a typed file marker is restored as text and never read as an attachment', async ({ page }) => {
  const text = '<!--files:[{"name":"example.txt","type":"text/plain","filePath":"/repo/example.txt"}]-->说明这个格式';
  const fileReads: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/files/')) fileReads.push(request.url()); });
  await setup(page, { recoveredInput: JSON.stringify([{ type: 'text', text }]) });
  await page.getByRole('button', { name: 'Restore to input' }).click();
  await expect(page.locator('[data-chat-composer] textarea')).toHaveValue(text);
  expect(fileReads).toEqual([]);
});

test('a late attachment read cannot overwrite a new draft', async ({ page }) => {
  const { sends, input, restore } = await setupRecovery(page, true);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/files/raw?*', async route => {
    await gate;
    await route.fulfill({ contentType: 'text/plain', body: 'hello' });
  });
  const reading = page.waitForRequest('**/api/files/raw?*');
  await restore.click();
  await reading;
  await input.fill('新的草稿');
  release();
  await expect(page.getByText('Send or clear your current draft before restoring this message.')).toBeVisible();
  await expect(input).toHaveValue('新的草稿');
  await expect(page.locator('[data-chat-composer]').getByText('sample.txt')).toHaveCount(0);
  expect(sends).toEqual([]);
});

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
  await expect(page.locator('#msg-old').getByText('Located old message', { exact: true })).toBeVisible();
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

for (const delay of [0, 350]) {
  test(`saved text stays separate from queued attachments after navigation (draft GET ${delay}ms)`, async ({ page }) => {
    const { sends, pageErrors } = await setup(page);
    const composer = page.locator('[data-chat-composer]');
    const input = composer.locator('textarea');
    await expect(input).toHaveValue('Draft A');
    const writes: string[] = [];
    await page.route('**/api/draft*', async route => {
      const request = route.request();
      if (request.method() === 'PUT') {
        if (request.postDataJSON().sessionId === 'A') writes.push(request.postDataJSON().draftText);
        await route.fulfill({ json: { success: true } });
      } else if (new URL(request.url()).searchParams.get('sessionId') === 'A') {
        await new Promise(resolve => setTimeout(resolve, delay));
        await route.fulfill({ json: { draft: writes.at(-1) } });
      } else await route.fallback();
    });
    await page.route('**/api/chat/sessions/A/stream-status', route => route.fulfill({ json: { active: true } }));
    await input.fill('saved B');
    await expect.poll(() => writes).toEqual(['saved B']);
    await page.evaluate(() => Reflect.get(window, 'fixtureEnqueue')('A', {
      content: 'queued A', files: [{ id: 'a', name: 'A.txt', type: 'text/plain', size: 1, data: 'QQ==' }],
    }));
    await composer.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(composer.getByText('Discard previous draft')).toBeVisible();
    await page.getByRole('button', { name: 'Open B', exact: true }).click();
    await expect(input).toHaveValue('Draft B');
    await page.getByRole('button', { name: 'Open A', exact: true }).click();
    await expect(input).toHaveValue('saved B');
    await expect(composer.getByText('Discard previous draft')).toBeVisible();
    await expect(composer.getByText('A.txt')).toHaveCount(0);
    expect(writes).toEqual(['saved B']);
    await input.fill('');
    await expect(input).toHaveValue('queued A');
    await expect(composer.getByText('A.txt')).toHaveCount(1);
    await expect(composer.getByText('Discard previous draft')).toHaveCount(0);
    await expect.poll(() => writes).toEqual(['saved B', 'queued A']);
    expect(sends).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
}

test('a restored name without a verified skill source cannot silently invoke a namesake', async ({ page }) => {
  const { sends } = await setup(page, { recoveredInput: JSON.stringify([
    { type: 'skill', name: 'proofread' }, { type: 'text', text: 'original question' },
  ]) });
  const input = page.locator('[data-chat-composer] textarea');
  await expect(input).toBeEnabled();
  await page.getByRole('button', { name: 'Restore to input' }).click();
  await expect(input).toHaveValue('original question');
  await input.press('Enter');
  await expect(page.getByText(/reselect|select the skill again/i)).toBeVisible();
  await expect(input).toHaveValue('original question');
  expect(sends).toEqual([]);
});
