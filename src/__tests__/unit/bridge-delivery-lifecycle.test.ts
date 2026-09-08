import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('importing bridge delivery does not keep an otherwise idle process alive', () => {
  const cwd = fileURLToPath(new URL('../../..', import.meta.url));
  const result = spawnSync(process.execPath, [
    './node_modules/tsx/dist/cli.mjs', '--import', './src/__tests__/unit/setup.ts',
    '--eval', 'import("./src/lib/bridge/delivery-layer.ts").then(() => console.log("delivery-imported"))',
  ], { cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.error, undefined, result.stderr);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /delivery-imported/);
});
