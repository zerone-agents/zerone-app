import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';

async function mountEditor(page: Page): Promise<void> {
  const result = await build({
    stdin: {
      contents: `
        import { createElement } from 'react';
        import { createRoot } from 'react-dom/client';
        import { EditView } from './src/components/layout/panels/EditView';
        const changes = [];
        window.__editViewChanges = changes;
        createRoot(document.getElementById('root')).render(createElement(EditView, {
          content: 'const first = 1;\\r\\nconst second = 2;\\r\\n',
          language: 'typescript',
          isDark: false,
          onChange: value => { changes.push(value); },
        }));
      `,
      resolveDir: process.cwd(),
      sourcefile: 'edit-view-regression.tsx',
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"test"' },
  });
  await page.setContent('<div id="root"></div>');
  await page.addScriptTag({ content: result.outputFiles[0].text });
  await page.waitForSelector('.cm-content');
}

test('opening CRLF content does not emit an editor change', async ({ page }) => {
  await mountEditor(page);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));

  expect(await page.evaluate(() => (window as unknown as { __editViewChanges: string[] }).__editViewChanges)).toEqual([]);
});

test('typing still emits an editor change', async ({ page }) => {
  await mountEditor(page);
  await page.locator('.cm-content').click();
  await page.keyboard.type('x');

  const changes = await page.evaluate(() => (window as unknown as { __editViewChanges: string[] }).__editViewChanges);
  expect(changes.length).toBeGreaterThan(0);
  expect(changes[changes.length - 1]).toContain('x');
});
