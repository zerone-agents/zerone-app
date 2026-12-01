import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';

let server: Server | undefined;
let url: string;
test.beforeAll(async () => {
  const bundle = await build({ entryPoints: ['src/__tests__/fixtures/completed-work-label.tsx'], bundle: true,
    platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, loader: { '.css': 'empty' } });
  server = createServer((request, response) => {
    if (request.url === '/fixture.js') {
      response.setHeader('Content-Type', 'text/javascript'); response.end(bundle.outputFiles[0].text);
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<!doctype html><html><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
    }
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as {port:number}).port}`;
});
test.afterAll(async () => { if (server) await new Promise<void>(resolve => server!.close(() => resolve())); });

for (const locale of ['en', 'zh']) {
  test(`completed work remains expandable without timing in ${locale}`, async ({ page }) => {
    await page.goto(`${url}?locale=${locale}`);
    const label = locale === 'en' ? 'Work completed' : '工作已完成';
    const toggle = page.locator('#unknown').getByRole('button', {name:label,exact:true});
    await expect(toggle).toBeVisible();
    await expect(page.getByText('historical process detail', {exact:true})).not.toBeVisible();
    await toggle.click();
    await expect(page.getByText('historical process detail', {exact:true})).toBeVisible();
    await toggle.click();
    await expect(page.getByText('historical process detail', {exact:true})).not.toBeVisible();
    await expect(page.locator('#unknown')).toContainText('Final answer');
    await expect(page.locator('#timed')).toContainText(locale === 'en' ? 'Worked for 5s' : '工作耗时 5s');
    await expect(page.locator('#plain').getByRole('button', {name:label,exact:true})).toBeDisabled();
    await expect(page.locator('#stream')).not.toContainText(label);
    await expect(page.locator('#original')).not.toContainText(label);
    await expect(page.locator('#original')).toContainText('Original display');
    await expect(page.locator('#zero')).toContainText(locale === 'en' ? 'Worked for 0s' : '工作耗时 0s');
  });
}
