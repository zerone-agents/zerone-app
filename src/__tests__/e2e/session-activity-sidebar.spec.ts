import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';

let server: Server | undefined;
let url: string;
test.beforeAll(async () => {
  const bundle = await build({
    entryPoints: ['src/__tests__/fixtures/session-activity-sidebar.tsx'], bundle: true,
    platform: 'browser', format: 'iife', jsx: 'automatic', write: false,
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' }, loader: { '.css': 'empty' },
    plugins: [{ name: 'isolate-sidebar-shell', setup(builder) {
      // Keep the real list, rows, project headers, sorting, and stream store.
      // Only replace Next navigation and the surrounding application's contexts.
      builder.onResolve({ filter: /^(next\/navigation|@\/hooks\/usePanel|@\/hooks\/useAppRouter|@\/hooks\/useScopedNavigationRequest|@\/hooks\/useScopedAsyncRequest)$/ }, args => ({ path: args.path, namespace: 'sidebar-shell' }));
      builder.onLoad({ filter: /.*/, namespace: 'sidebar-shell' }, args => ({
        loader: 'jsx', resolveDir: process.cwd(), contents: args.path === 'next/navigation'
          ? `export const usePathname = () => '/chat/unrelated';
             export const useRouter = () => ({ push: () => true, replace: () => true, back() {}, forward() {}, refresh() {}, prefetch() {} });`
          : args.path === '@/hooks/useAppRouter'
            ? `export const useAppRouter = () => ({ push: () => true, confirm: () => null });`
            : args.path === '@/hooks/useScopedNavigationRequest'
              ? `export const useScopedNavigationRequest = () => () => null;`
              : args.path === '@/hooks/useScopedAsyncRequest'
                ? `export const useScopedAsyncRequest = () => () => null;`
                : `const empty = new Set(); export const usePanel = () => ({ streamingSessionId: '', pendingApprovalSessionId: '' });
                export const useStreaming = () => ({ activeStreamingSessions: empty, pendingApprovalSessionIds: empty, pendingQuestionSessionIds: empty, completedSessions: empty, markSessionRead() {} });`,
      }));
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
test.afterAll(async () => {
  if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
});

test('background activity promptly reorders rendered sessions without changing pinned or project order', async ({ page }) => {
  const session = (id: string, title: string, project: string, day: number, pinned = 0) => ({
    id, title, working_directory: `/projects/${project}`, project_name: project,
    updated_at: `2026-01-${String(day).padStart(2, '0')} 00:00:00.000`, pinned, status: 'active',
  });
  const sessions = [session('pinned', 'Pinned conversation', 'Zeta', 1, 1),
    session('A', 'Older Alpha conversation', 'Alpha', 1), session('B', 'Newer Alpha conversation', 'Alpha', 2),
    session('Z', 'Zeta conversation', 'Zeta', 10)];
  await page.route('**/api/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/chat/sessions') {
      await route.fulfill({ json: { sessions: [...sessions].sort((a, b) => b.pinned - a.pinned || b.updated_at.localeCompare(a.updated_at)) } });
    } else {
      await route.fulfill({ json: pathname === '/api/settings/app' ? { settings: {} } : {} });
    }
  });
  await page.clock.install();
  await page.goto(url);
  const links = page.locator('aside a[href^="/chat/"]');
  const original = ['Pinned conversation', 'Newer Alpha conversation', 'Older Alpha conversation', 'Zeta conversation'];
  const promoted = ['Pinned conversation', 'Older Alpha conversation', 'Newer Alpha conversation', 'Zeta conversation'];
  await expect(links).toHaveText(original);
  // Pausing the browser clock excludes the existing five-second polling fallback.
  await page.clock.pauseAt(new Date());
  for (const [id, day, phase, expected] of [
    ['A', 11, 'start', promoted], ['B', 12, 'start', original], ['A', 13, 'finish', promoted],
  ] as const) {
    const timestamp = `2026-01-${day} 00:00:00.000`;
    sessions.find(item => item.id === id)!.updated_at = timestamp;
    await page.evaluate(({ id, timestamp, phase }) => {
      Reflect.get(window, phase === 'start' ? 'fixtureStartSession' : 'fixtureFinishSession')(id, Date.parse(timestamp.replace(' ', 'T') + 'Z'));
    }, { id, timestamp, phase });
    await page.clock.runFor(350);
    await expect(links).toHaveText(expected, { timeout: 1500 });
  }
});
