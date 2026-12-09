import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const runtimeFiles = [
  'backups/database.sqlite',
  'backups/unrelated.txt',
  'backups/pre-schema-1000-example/database.sqlite',
  'backups/import-repair-example/legacy/example/transcript.json',
  'backups/session-store-example/database.sqlite',
  'private-runtime/database.sqlite',
  'private-runtime/transcript.json',
  'private-runtime/todos.json',
  '.agents/sessions/example/transcript.json',
];
const requiredAsset = 'assets/required.txt';
const routes = [
  { name: 'pre-schema', module: 'pre-schema-backup', exported: 'backupBeforeSessionSchema', args: 'input.db, input.targetVersion, input.options' },
  { name: 'repair', module: 'rebuild-import-snapshot', exported: 'rebuildImportSnapshot', args: 'input.db, input.appId, input.legacyRoot' },
];

test('production builds keep session runtime data out of traces and standalone copies', { timeout: 180_000 }, async (t) => {
  // Keep dependencies inside Turbopack's filesystem root without copying node_modules.
  // This separate project never touches the application's .next or starts a server.
  const fixture = await mkdtemp(join(repositoryRoot, '.runtime-data-tracing-'));
  const write = async (path, content) => {
    const target = join(fixture, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  };
  try {
    await write('package.json', JSON.stringify({ name: 'runtime-data-tracing-fixture', private: true }));
    await write('next.config.mjs', `
      export default {
        output: 'standalone',
        turbopack: { root: ${JSON.stringify(repositoryRoot)} },
        outputFileTracingRoot: ${JSON.stringify(repositoryRoot)},
        serverExternalPackages: ['better-sqlite3', '@zerone-agent/agent-sdk'],
        experimental: { cpus: 2 },
      };
    `);
    await write('jsconfig.json', JSON.stringify({ compilerOptions: { paths: { '@/*': ['../src/*'] } } }));
    // Do not inherit the application's instrumentation/startup side effects.
    await write('instrumentation.js', 'export async function register() {}');
    for (const file of runtimeFiles) await write(file, 'Private runtime fixture; must not ship.');
    await write(requiredAsset, 'Required build asset; must ship.');
    for (const route of routes) {
      // Import the actual production modules and their dependencies, not rewritten
      // copies or mocked implementations. POST handlers are never invoked.
      await write(`app/${route.name}/route.js`, `
        import { readFileSync } from 'node:fs';
        import { join } from 'node:path';
        import { ${route.exported} } from '../../../src/lib/session-store/${route.module}';
        export function GET() {
          return new Response(readFileSync(join(process.cwd(), 'assets', 'required.txt')));
        }
        export async function POST(request) {
          const input = await request.json();
          await ${route.exported}(${route.args});
          return new Response('done');
        }
      `);
    }

    const build = spawnSync(process.execPath, [join(repositoryRoot, 'node_modules/next/dist/bin/next'), 'build'], {
      cwd: fixture,
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ZERONE_DATA_DIR: join(fixture, 'test-data') },
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const output = `${build.stdout ?? ''}\n${build.stderr ?? ''}`;
    assert.equal(build.status, 0, `Next build failed (${build.error?.message ?? build.signal ?? build.status}):\n${output}`);

    for (const route of routes) {
      await t.test(`${route.name} excludes runtime files but retains required assets`, async () => {
        const manifest = join(fixture, '.next/server/app', route.name, 'route.js.nft.json');
        const { files } = JSON.parse(await readFile(manifest, 'utf8'));
        const traced = new Set(files.map(file => resolve(dirname(manifest), file)));
        assert.ok(traced.has(join(fixture, requiredAsset)), 'The positive-control asset must be traced');
        assert.deepEqual(runtimeFiles.filter(file => traced.has(join(fixture, file))), [], `${route.name} incorrectly traces runtime data\n${output}`);
      });
    }
    await t.test('standalone copies include only the required fixture asset', () => {
      const standalone = join(fixture, '.next/standalone', relative(repositoryRoot, fixture));
      assert.ok(existsSync(join(standalone, requiredAsset)), 'The required asset must be copied');
      for (const file of runtimeFiles) {
        assert.equal(existsSync(join(standalone, file)), false, `Standalone incorrectly ships ${file}`);
      }
    });
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
