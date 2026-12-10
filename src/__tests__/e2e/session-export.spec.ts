import { test, expect, type Download } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';

let server: Server | undefined;
let fixtureUrl: string;

test.beforeAll(async () => {
  const bundle = await build({
    entryPoints: ['src/__tests__/fixtures/session-export.tsx'],
    bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
  });
  server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    const session = url.pathname.match(/^\/api\/chat\/sessions\/([AB])\/export$/)?.[1];
    if (session) {
      const locale = url.searchParams.get('locale');
      const format = url.searchParams.get('format');
      const title = locale === 'zh' ? `会话-${session}` : `Conversation-${session}`;
      const extension = format === 'json' ? 'json' : 'md';
      response.writeHead(200, {
        'Content-Type': format === 'json' ? 'application/json' : 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${title}.${extension}`)}`,
      });
      response.end(format === 'json'
        ? JSON.stringify({ sessionId: session, locale, text: 'Complete saved history 完整记录' })
        : `# ${title}\n\nComplete saved history 完整记录\n`);
      return;
    }
    if (url.pathname === '/fixture.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' });
      response.end(bundle.outputFiles[0].text);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><head><style>body{font-family:sans-serif;padding:24px}nav{display:flex;gap:12px;margin-bottom:24px}button{padding:8px}svg{width:16px;height:16px}[role=menu]{background:white;border:1px solid #ccc;padding:8px;max-width:320px}[role=menuitem]{padding:8px}</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>');
  });
  await new Promise<void>((resolve, reject) => { server!.once('error', reject); server!.listen(0, '127.0.0.1', resolve); });
  fixtureUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

test.afterAll(async () => { if (server) await new Promise<void>(resolve => server!.close(() => resolve())); });

async function downloadedText(download: Download): Promise<string> {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

for (const locale of ['en', 'zh'] as const) {
  for (const format of ['json', 'markdown'] as const) {
    test(`${locale} ${format} menu action downloads complete content with the server filename`, async ({ page }) => {
      await page.goto(fixtureUrl);
      if (locale === 'zh') await page.getByRole('button', { name: '中文', exact: true }).click();
      await page.getByRole('button', { name: locale === 'zh' ? '导出会话' : 'Export conversation', exact: true }).click();
      await expect(page.getByText(locale === 'zh' ? /导出当前对话中已保存的消息/ : /Exports saved messages in the current conversation/)).toBeVisible();
      const downloadReady = page.waitForEvent('download');
      await page.getByRole('menuitem', { name: format === 'json' ? 'JSON' : 'Markdown', exact: true }).click();
      const download = await downloadReady;
      const title = locale === 'zh' ? '会话-A' : 'Conversation-A';
      expect(download.suggestedFilename()).toBe(`${title}.${format === 'json' ? 'json' : 'md'}`);
      const text = await downloadedText(download);
      if (format === 'json') expect(JSON.parse(text)).toEqual({ sessionId: 'A', locale, text: 'Complete saved history 完整记录' });
      else expect(text).toBe(`# ${title}\n\nComplete saved history 完整记录\n`);
      await expect(page.getByRole('button', { name: locale === 'zh' ? '导出会话' : 'Export conversation', exact: true })).toBeEnabled();
    });
  }
}

test('failed export shows a translated toast without downloading the error payload', async ({ page }) => {
  const downloads: Download[] = [];
  page.on('download', download => downloads.push(download));
  await page.route('**/api/chat/sessions/A/export?*', route => route.fulfill({ status: 500, json: { error: 'fixture failure' } }));
  await page.goto(fixtureUrl);
  await page.getByRole('button', { name: '中文', exact: true }).click();
  await page.getByRole('button', { name: '导出会话', exact: true }).click();
  await page.getByRole('menuitem', { name: 'JSON', exact: true }).click();
  await expect(page.getByText('无法导出此会话，请重试。', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出会话', exact: true })).toBeEnabled();
  expect(downloads).toHaveLength(0);
});

test('changing sessions cancels a pending export and the new session can download', async ({ page }) => {
  const downloads: Download[] = [];
  page.on('download', download => downloads.push(download));
  let release!: () => void;
  let requested!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { requested = resolve; });
  await page.route('**/api/chat/sessions/A/export?*', async route => {
    requested();
    await gate;
    await route.fulfill({ json: { stale: 'A' } });
  });
  await page.goto(fixtureUrl);
  await page.getByRole('button', { name: 'Export conversation', exact: true }).click();
  await page.getByRole('menuitem', { name: 'JSON', exact: true }).click();
  await started;
  await expect(page.getByRole('button', { name: 'Exporting conversation...', exact: true })).toBeDisabled();
  const cancelled = page.waitForEvent('requestfailed', { predicate: request => request.url().includes('/sessions/A/export') });
  await page.getByRole('button', { name: 'Open B', exact: true }).click();
  await expect(page.getByTestId('session')).toHaveText('B');
  await cancelled;
  release();
  await page.getByRole('button', { name: 'Export conversation', exact: true }).click();
  const downloadReady = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'JSON', exact: true }).click();
  const download = await downloadReady;
  expect(JSON.parse(await downloadedText(download))).toEqual({ sessionId: 'B', locale: 'en', text: 'Complete saved history 完整记录' });
  expect(download.suggestedFilename()).toBe('Conversation-B.json');
  expect(downloads).toHaveLength(1);
  await expect(page.getByText('Could not export this conversation. Please try again.', { exact: true })).toHaveCount(0);
});
