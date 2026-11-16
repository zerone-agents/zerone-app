import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getLocalPdfOptions } from '../../lib/preview-pdf-assets';
import { ESLint } from 'eslint';

describe('local PDF runtime assets', () => {
  it('does not lint generated third-party worker bundles as application source', async () => {
    const eslint = new ESLint();
    assert.equal(await eslint.isPathIgnored('public/vendor/pdfjs/pdf.worker.min.mjs'), true);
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
  it('prepares assets byte-for-byte from the installed PDF.js package', async () => {
    const result = spawnSync(process.execPath, ['scripts/prepare-pdf-assets.mjs'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    for (const [source, target] of [
      ['LICENSE', 'LICENSE'],
      ['build/pdf.worker.min.mjs', 'pdf.worker.min.mjs'],
      ['legacy/build/pdf.worker.min.mjs', 'pdf.worker.legacy.min.mjs'],
      ['cmaps/Adobe-GB1-UCS2.bcmap', 'cmaps/Adobe-GB1-UCS2.bcmap'],
      ['standard_fonts/LiberationSans-Regular.ttf', 'standard_fonts/LiberationSans-Regular.ttf'],
      ['wasm/openjpeg.wasm', 'wasm/openjpeg.wasm'],
    ]) {
      assert.deepEqual(await readFile(path.join('public/vendor/pdfjs', target)), await readFile(path.join('node_modules/pdfjs-dist', source)));
    }
  });
  it('includes public PDF assets in Electron standalone resources', async () => {
    const builder = await readFile('electron-builder.yml', 'utf8');
    assert.match(builder, /- from: public\/\s+to: standalone\/public\/\s+filter: \["\*\*\/\*"\]/);
    const buildScript = await readFile('scripts/build-electron.mjs', 'utf8');
    assert.match(buildScript, /const publicSrc = 'public'/);
    assert.match(buildScript, /const publicDest = '\.next\/standalone\/public'/);
  });
});
