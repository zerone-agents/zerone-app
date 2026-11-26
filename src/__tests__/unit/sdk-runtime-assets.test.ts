import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

test('standalone SDK tool descriptions must exist and match the installed SDK', () => {
  const root = mkdtempSync(join(tmpdir(), 'sdk-assets-test-'));
  const source = join(root, 'source');
  const output = join(root, 'standalone');
  const tools = join('node_modules', '@zerone-agent', 'agent-sdk', 'dist', 'tools');
  const moduleUrl = pathToFileURL(join(process.cwd(), 'scripts/check-sdk-runtime-assets.mjs')).href;
  const check = () => JSON.parse(execFileSync(process.execPath, [
    '--input-type=module', '-e',
    `import { missingSdkRuntimeAssets } from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify(missingSdkRuntimeAssets(process.argv[1], process.argv[2])))`,
    source, output,
  ], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'pipe' })) as string[];

  try {
    mkdirSync(join(source, tools), { recursive: true });
    mkdirSync(join(output, tools), { recursive: true });
    assert.throws(check);
    writeFileSync(join(source, tools, 'memory.txt'), 'description');
    assert.deepEqual(check(), [join(tools, 'memory.txt')]);
    writeFileSync(join(output, tools, 'memory.txt'), 'stale');
    assert.deepEqual(check(), [join(tools, 'memory.txt')]);
    writeFileSync(join(output, tools, 'memory.txt'), 'description');
    assert.deepEqual(check(), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
