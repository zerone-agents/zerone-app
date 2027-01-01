import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { getLocalPdfOptions } from '../../lib/preview-pdf-assets';
import { ESLint } from 'eslint';
import { parse as parseYaml } from 'yaml';

describe('local PDF runtime assets', () => {
  it('does not lint generated third-party worker bundles as application source', async () => {
    const eslint = new ESLint();
    assert.equal(await eslint.isPathIgnored('public/vendor/pdfjs/pdf.worker.min.mjs'), true);
    assert.equal(await eslint.isPathIgnored('.pdfjs-prepare-ABC123/pdf.worker.min.mjs'), true);
    assert.equal(await eslint.isPathIgnored('.pdfjs-prepare-ABC123/wasm/quickjs-eval.js'), true);
    assert.equal(await eslint.isPathIgnored('src/lib/preview-pdf-assets.ts'), false);
  });
  it('configures worker, character maps, fonts and wasm without a CDN', () => {
    const options = getLocalPdfOptions('/vendor/pdfjs/');
    assert.equal(options.workerSrc, '/vendor/pdfjs/pdf.worker.min.mjs');
    assert.equal(options.legacyWorkerSrc, '/vendor/pdfjs/pdf.worker.legacy.min.mjs');
    assert.equal(options.cMapUrl, '/vendor/pdfjs/cmaps/');
    assert.equal(options.standardFontDataUrl, '/vendor/pdfjs/standard_fonts/');
    assert.equal(options.wasmUrl, '/vendor/pdfjs/wasm/');
    assert.equal(options.webFallbackScripts, 'never');
  });
  it('refreshes installed PDF.js assets byte-for-byte across concurrent prepares', async t => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'pdf-assets-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const source = path.resolve('node_modules/pdfjs-dist');
    await mkdir(path.join(cwd, 'node_modules'));
    await symlink(source, path.join(cwd, 'node_modules/pdfjs-dist'), 'junction');
    const destination = path.join(cwd, 'public/vendor/pdfjs');
    const run = promisify(execFile);
    const prepare = () => run(process.execPath, [path.resolve('scripts/prepare-pdf-assets.mjs')], { cwd });
    await prepare();
    await writeFile(path.join(destination, 'cmaps/Adobe-GB1-UCS2.bcmap'), 'stale');

    const results = await Promise.allSettled(Array.from({ length: 4 }, prepare));
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }

    const assets = [
      ['LICENSE', 'LICENSE'],
      ['build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
      ['legacy/build/pdf.worker.min.mjs', 'pdf.worker.legacy.min.mjs'],
    ];
    for (const directory of ['cmaps', 'standard_fonts', 'wasm']) {
      for (const file of await readdir(path.join(source, directory))) {
        const name = path.join(directory, file);
        assets.push([name, name]);
      }
    }
    for (const [from, to] of assets) {
      assert.deepEqual(await readFile(path.join(destination, to)), await readFile(path.join(source, from)), to);
    }
    assert.deepEqual((await readdir(cwd)).filter(name => name.startsWith('.pdfjs-prepare-')), []);
  });
  it('includes public PDF assets in Electron standalone resources once', async () => {
    const builderText = await readFile('electron-builder.yml', 'utf8');
    const builder = parseYaml(builderText) as {
      extraResources: Array<{ from: string; to?: string; filter?: string | string[] }>;
    };
    const buildScript = await readFile('scripts/build-electron.mjs', 'utf8');
    assert.match(buildScript, /const publicSrc = 'public'/);
    assert.match(buildScript, /const publicDest = '\.next\/standalone\/public'/);

    const projectRoot = process.cwd();
    const outRoot = path.join(projectRoot, '__resources__');
    const req = createRequire(import.meta.url);
    const ebReq = createRequire(req.resolve('electron-builder/package.json'));
    const { FileMatcher } = ebReq('app-builder-lib/out/fileMatcher') as {
      FileMatcher: new (
        from: string,
        to: string,
        macroExpander: (p: string) => string,
        patterns?: string | string[],
      ) => {
        createFilter: () => (filePath: string, stat: { isDirectory: () => boolean; isFile: () => boolean }) => boolean;
      };
    };

    const normalize = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
    const assetRelPaths = [
      'vendor/pdfjs/pdf.worker.min.mjs',
      'vendor/pdfjs/pdf.worker.legacy.min.mjs',
      'vendor/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap',
      'vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
      'vendor/pdfjs/wasm/quickjs-eval.js',
      'vendor/pdfjs/wasm/jbig2.wasm',
    ];
    const sourceCandidates = [
      { root: 'public', destPrefix: 'public' },
      { root: '.next/standalone/public', destPrefix: 'public' },
    ];

    for (const rel of assetRelPaths) {
      const targetRel = `standalone/public/${rel}`;
      const matchedFrom: string[] = [];

      for (const entry of builder.extraResources) {
        const entryFrom = normalize(entry.from);
        const entryTo = normalize(entry.to ?? '.');
        const matcher = new FileMatcher(
          path.join(projectRoot, entryFrom),
          path.join(outRoot, entryTo),
          p => p,
          entry.filter,
        );
        const filter = matcher.createFilter();

        for (const candidate of sourceCandidates) {
          const candidatePath = normalize(`${candidate.root}/${rel}`);
          if (candidatePath !== entryFrom && !candidatePath.startsWith(`${entryFrom}/`)) continue;
          const insideFrom = path.posix.relative(entryFrom, candidatePath);
          const mappedDest = normalize(path.posix.join(entryTo, insideFrom));
          if (mappedDest !== targetRel) continue;

          // Verify every ancestor directory and the file itself pass the matcher filter.
          const parts = insideFrom.split('/');
          let allowed = true;
          for (let i = 1; i <= parts.length; i++) {
            const isDir = i < parts.length;
            const fullPath = path.join(projectRoot, entryFrom, ...parts.slice(0, i));
            if (!filter(fullPath, { isDirectory: () => isDir, isFile: () => !isDir })) {
              allowed = false;
              break;
            }
          }
          if (allowed) matchedFrom.push(entryFrom);
        }
      }

      assert.deepEqual(
        matchedFrom,
        ['.next/standalone'],
        `Expected ${rel} to be copied into ${targetRel} exactly once from .next/standalone`,
      );
    }
  });
});
