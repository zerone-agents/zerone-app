import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';

let server: Server;
let url: string;
test.beforeAll(async () => {
  const bundle = await build({ entryPoints: ['src/__tests__/fixtures/message-window.tsx'], bundle: true,
    platform: 'browser', format: 'iife', jsx: 'automatic', write: false });
  server = createServer((request, response) => {
    if (request.url === '/fixture.js') {
      response.setHeader('Content-Type', 'text/javascript'); response.end(bundle.outputFiles[0].text);
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<!doctype html><html><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });

test('mounts a bounded visible window, preserves measured placeholders, and keeps the active tail', async ({ page }) => {
  await page.goto(url);
  await expect(page.locator('#row-199')).toHaveAttribute('data-message-window', 'mounted');
  await expect.poll(() => page.locator('[data-row-content]').count()).toBeLessThan(30);
  await expect(page.locator('#row-10')).toHaveAttribute('data-message-window', 'placeholder');
  await page.getByRole('button', { name: 'Search row 10' }).click();
  await expect(page.locator('[data-row-content="10"]')).toBeVisible();
  const measured = await page.locator('#row-10').evaluate(element => element.getBoundingClientRect().height);
  expect(measured).toBe(140);
  await page.getByRole('button', { name: 'Update tail' }).click();
  await expect(page.locator('#live-tail')).toHaveText('Live tail 1');
  await expect(page.locator('#row-199')).toHaveAttribute('data-message-window', 'mounted');
});

test('unmounts scrolled-out content without changing its measured row height', async ({ page }) => {
  await page.goto(url);
  await page.locator('#row-195').scrollIntoViewIfNeeded();
  await expect(page.locator('#row-195')).toHaveAttribute('data-message-window', 'mounted');
  const height = await page.locator('#row-195').evaluate(element => element.getBoundingClientRect().height);
  await page.getByRole('button', { name: 'Search row 10' }).click();
  await expect(page.locator('#row-195')).toHaveAttribute('data-message-window', 'placeholder');
  expect(await page.locator('#row-195').evaluate(element => element.getBoundingClientRect().height)).toBe(height);
});

test('keeps a focused input mounted when the viewport moves away', async ({ page }) => {
  await page.goto(url);
  const input = page.getByRole('textbox', { name: 'input-195', exact: true });
  await page.locator('#row-195').scrollIntoViewIfNeeded();
  await input.fill('unsaved edit');
  await input.focus();
  await page.locator('#row-10').evaluate(element => element.scrollIntoView({ block: 'center' }));
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('unsaved edit');
  await expect(page.locator('#row-195')).toHaveAttribute('data-message-window', 'mounted');
});

test('searching back and forth renders complete target content and remains windowed', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  for (const index of [10, 180, 10, 180]) {
    await page.getByRole('button', { name: `Search row ${index}`, exact: true }).click();
    await expect(page.locator(`[data-row-content="${index}"]`)).toBeVisible();
    await expect(page.locator(`[data-row-content="${index}"]`)).toContainText(`Complete message ${index}`);
    await expect.poll(() => page.locator('[data-row-content]').count()).toBeLessThan(35);
  }
  expect(errors).toEqual([]);
});
