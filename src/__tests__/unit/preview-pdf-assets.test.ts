import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { getLocalPdfOptions } from '../../lib/preview-pdf-assets';
import { ESLint } from 'eslint';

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
  it('includes public PDF assets in Electron standalone resources', async () => {
    const builder = await readFile('electron-builder.yml', 'utf8');
    assert.match(builder, /- from: public\/\s+to: standalone\/public\/\s+filter: \["\*\*\/\*"\]/);
    const buildScript = await readFile('scripts/build-electron.mjs', 'utf8');
    assert.match(buildScript, /const publicSrc = 'public'/);
    assert.match(buildScript, /const publicDest = '\.next\/standalone\/public'/);
  });
});
