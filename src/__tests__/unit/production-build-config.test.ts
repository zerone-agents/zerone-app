import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { repositoryOnlyTraceExcludes } from '../../../scripts/repository-trace-policy.mjs';

const packageJson = JSON.parse(
  readFileSync(join(process.cwd(), 'package.json'), 'utf8'),
) as { scripts: Record<string, string> };
const instrumentationSource = readFileSync(
  join(process.cwd(), 'src/instrumentation.ts'),
  'utf8',
);
const healthRouteSource = readFileSync(
  join(process.cwd(), 'src/app/api/health/route.ts'),
  'utf8',
);
const nextConfigSource = readFileSync(
  join(process.cwd(), 'next.config.ts'),
  'utf8',
);
const nftTraceSource = readFileSync(
  join(process.cwd(), 'scripts/check-nft-trace.mjs'),
  'utf8',
);

test('enables the unified preview by default only on supported build platforms', () => {
  const configUrl = pathToFileURL(join(process.cwd(), 'next.config.ts')).href;
  for (const [platform, expected] of [['darwin', '1'], ['linux', '0'], ['win32', '1']] as const) {
    const env = { ...process.env };
    delete env.NEXT_PUBLIC_UNIFIED_PREVIEW;
    const source = `Object.defineProperty(process, 'platform', { value: ${JSON.stringify(platform)} }); const c = await import(${JSON.stringify(configUrl)}); console.log((c.default.default ?? c.default).env.NEXT_PUBLIC_UNIFIED_PREVIEW);`;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  }
});

test('uses the Next.js default Turbopack production builder', () => {
  assert.equal(
    packageJson.scripts.build,
    'cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/next/dist/bin/next build && node scripts/prune-instrumentation-trace.mjs && node scripts/prepare-standalone-native-bindings.mjs && npm run check:nft-trace && npm run check:standalone-loads',
  );
});

test('checks standalone file traces after the production build', () => {
  assert.match(packageJson.scripts.build, /npm run check:nft-trace/);
});

test('excludes repository git metadata from standalone traces', () => {
  assert.ok(repositoryOnlyTraceExcludes.includes('./.git/**/*'));
});

test('prepares and validates every supported better-sqlite3 native binding', () => {
  assert.match(
    packageJson.scripts.build,
    /prepare-standalone-native-bindings\.mjs.*npm run check:nft-trace/,
  );
  assert.match(nftTraceSource, /darwin-arm64\.node/);
  assert.match(nftTraceSource, /darwin-x64\.node/);
  assert.match(nftTraceSource, /win32-x64\.node/);
});

test('allows Shiki WebAssembly compilation in the production CSP', () => {
  assert.match(
    nextConfigSource,
    /script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'/,
  );
});

test('allows PDF.js to read locally created Blob URLs in the production CSP', () => {
  assert.match(nextConfigSource, /connect-src 'self' blob:/);
});

test('keeps background Agent runtime imports out of the shared instrumentation trace', () => {
  assert.doesNotMatch(instrumentationSource, /@\/lib\/agent-client/);
  assert.match(healthRouteSource, /await import\('@\/lib\/agent-client'\)/);
  assert.match(healthRouteSource, /initMemorySummaryScheduler\(\)/);
  assert.match(healthRouteSource, /initDreamScheduler\(\)/);
});
