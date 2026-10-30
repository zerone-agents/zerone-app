import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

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

test('uses the Next.js default Turbopack production builder', () => {
  assert.equal(
    packageJson.scripts.build,
    'cross-env ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/next/dist/bin/next build && node scripts/prune-instrumentation-trace.mjs && node scripts/prepare-standalone-native-bindings.mjs && npm run check:nft-trace',
  );
});

test('checks standalone file traces after the production build', () => {
  assert.match(packageJson.scripts.build, /npm run check:nft-trace/);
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

test('keeps background Agent runtime imports out of the shared instrumentation trace', () => {
  assert.doesNotMatch(instrumentationSource, /@\/lib\/agent-client/);
  assert.match(healthRouteSource, /await import\('@\/lib\/agent-client'\)/);
  assert.match(healthRouteSource, /initMemorySummaryScheduler\(\)/);
  assert.match(healthRouteSource, /initDreamScheduler\(\)/);
});
