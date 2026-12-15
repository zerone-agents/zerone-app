import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { build } from 'esbuild';
import { runInNewContext } from 'node:vm';

// Exercise the bundled main-process entry with a fake browser and backend.
async function loginHarness(packaged: boolean) {
  const result = await build({
    entryPoints: ['electron/auth-window.ts'], bundle: true, platform: 'node',
    external: ['electron'], write: false, format: 'cjs',
    plugins: [{
      name: 'fixture-config',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/config$/ }, () => ({ path: 'config', namespace: 'fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: "export const getBackendUrl = () => 'https://example.test'; export const getLoginWindowUrl = () => 'https://example.test/login';",
        }));
      },
    }],
  });
  const fixture = { exports: {} };
  let external = 0;
  let exchanges = 0;
  let finish: ((url: string | null) => void) | undefined;
  const native = {
    start: (_url: string, callback: typeof finish) => { finish = callback; },
    cancel: () => { finish = undefined; },
  };
  const electron = {
    app: { isPackaged: packaged, getAppPath: () => '/fixture' },
    shell: { openExternal: async () => { external++; } },
  };
  runInNewContext(result.outputFiles[0].text, {
    module: fixture, console, URL, AbortSignal, process: { platform: 'darwin' },
    setTimeout: () => 1, clearTimeout: () => {},
    require: (id: string) => id === 'electron' ? electron : id.endsWith('.node') ? native : path,
    fetch: async (url: string) => {
      if (url.endsWith('/login')) return new Response(null, {
        status: 302, headers: { location: 'https://example.test/authorize?state=expected' },
      });
      exchanges++;
      return Response.json({ access_token: 'fixture' });
    },
  });
  const auth = fixture.exports as typeof import('../../../electron/auth-window');
  const pending = auth.performOAuthLogin();
  await new Promise(resolve => setImmediate(resolve));
  return { auth, pending, finish, external, exchanges: () => exchanges };
}

test('macOS dev completes login even when another application owns zerone://', async () => {
  const h = await loginHarness(false);
  assert.equal(h.external, 0);
  assert.ok(h.finish);
  h.finish('zerone://auth/callback?state=expected&code=fixture');
  assert.ok((await h.pending)?.success);
  assert.equal(h.exchanges(), 1);
});

test('packaged macOS still uses its registered protocol', async () => {
  const h = await loginHarness(true);
  assert.equal(h.external, 1);
  assert.equal(h.finish, undefined);
  h.auth.cancelLogin();
  assert.equal(await h.pending, null);
});

test('dev rejects mismatched state or callback destination before exchange', async () => {
  for (const callback of [
    'zerone://auth/callback?state=other&code=fixture',
    'zerone://other/callback?state=expected&code=fixture',
    'zerone://auth/callback-extra?state=expected&code=fixture',
    'invalid',
  ]) {
    const h = await loginHarness(false);
    h.finish!(callback);
    await assert.rejects(h.pending, /protocol_error/);
    assert.equal(h.exchanges(), 0);
  }
});

test('a cancelled native login cannot complete a later request', async () => {
  const h = await loginHarness(false);
  h.finish!(null);
  assert.equal(await h.pending, null);
  h.finish!('zerone://auth/callback?state=expected&code=fixture');
  assert.equal(h.exchanges(), 0);
});
