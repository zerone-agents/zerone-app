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
  const bundle = await build({
    entryPoints: ['src/__tests__/fixtures/assistant-message-actions.tsx'], bundle: true,
    platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, loader: { '.css': 'empty' },
  });
  server = createServer((request, response) => {
    if (request.url === '/fixture.js') {
      response.setHeader('Content-Type', 'text/javascript'); response.end(bundle.outputFiles[0].text);
    } else if (request.url === '/fixture.css') {
      response.setHeader('Content-Type', 'text/css'); response.end(styles.css);
    } else if (request.url?.startsWith('/api/')) {
      response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ settings: {} }));
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
    }
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => {
  if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
});

for (const locale of ['en', 'zh']) {
  test(`SDK history without legacy rowid exposes working actions in ${locale}`, async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (text: string) => { Reflect.set(window, 'copiedAssistantText', text); },
      } });
    });
    await page.goto(`${url}?locale=${locale}`);
    const message = page.locator('#msg-assistant-display');
    const copy = message.getByRole('button', { name: locale === 'en' ? 'Copy' : '复制', exact: true });
    const like = message.getByRole('button', { name: locale === 'en' ? 'Like' : '点赞', exact: true });
    const dislike = message.getByRole('button', { name: locale === 'en' ? 'Dislike' : '点踩', exact: true });
    await expect(message).toContainText('Final assistant answer');
    await expect(copy).toBeVisible();
    await expect(copy.locator('..')).toHaveCSS('opacity', '1');
    await expect(like).toBeVisible();
    await expect(dislike).toBeVisible();
    await expect(message.getByRole('button', { name: locale === 'en' ? 'Fork from here' : '从此处分叉', exact: true })).toBeVisible();
    await copy.click();
    await expect.poll(() => page.evaluate(() => Reflect.get(window, 'copiedAssistantText'))).toBe('Final assistant answer');
    for (const [button, feedback] of [[like, 'positive'], [like, null], [dislike, 'negative']] as const) {
      const request = page.waitForRequest(req => req.url().endsWith('/api/chat/messages') && req.method() === 'PATCH');
      await button.click();
      expect((await request).postDataJSON()).toEqual({
        session_id: 'app-fixture',
        sources: [
          { sessionId: 'sdk-fixture', branchId: 'branch-1', messageId: 'assistant-detail', recordId: 'record-detail' },
          { sessionId: 'sdk-fixture', branchId: 'branch-1', messageId: 'assistant-final', recordId: 'record-final' },
        ],
        attributes: { feedback },
      });
      await expect(like).toHaveAttribute('aria-pressed', feedback === 'positive' ? 'true' : 'false');
      await expect(dislike).toHaveAttribute('aria-pressed', feedback === 'negative' ? 'true' : 'false');
    }
    await page.reload();
    await expect(page.locator('#msg-assistant-display').getByRole('button', { name: locale === 'en' ? 'Copy' : '复制', exact: true })).toBeVisible();
  });
}

for (const scenario of ['temporary', 'streaming']) {
  test(`${scenario} output has no persisted message actions`, async ({ page }) => {
    await page.goto(`${url}?scenario=${scenario}`);
    await expect(page.getByText(scenario === 'streaming' ? 'Live assistant answer' : 'Final assistant answer', { exact: true })).toBeVisible();
    for (const name of ['Copy', 'Like', 'Dislike', 'Fork from here']) {
      await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
  });
}

test('a persisted positive vote can be cleared after reading history', async ({ page }) => {
  await page.goto(`${url}?feedback=positive`);
  const like = page.locator('#msg-assistant-display').getByRole('button', { name: 'Like', exact: true });
  await expect(like).toHaveAttribute('aria-pressed', 'true');
  const request = page.waitForRequest(req => req.url().endsWith('/api/chat/messages') && req.method() === 'PATCH');
  await like.click();
  expect((await request).postDataJSON()).toMatchObject({ attributes: { feedback: null } });
  await expect(like).toHaveAttribute('aria-pressed', 'false');
});
