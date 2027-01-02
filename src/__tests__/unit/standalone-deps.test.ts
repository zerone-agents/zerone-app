import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ensureStandaloneDeps } from '../../../scripts/ensure-standalone-deps.mjs';
import { checkStandaloneLoads } from '../../../scripts/check-standalone-loads.mjs';

function writeFile(filePath: string, content: string) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

test('ensureStandaloneDeps copies missing transitive runtime deps while keeping discord-api-types and skipping *.map', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-standalone-deps-'));
  try {
    const root = path.join(tmp, 'repo');
    const standalone = path.join(root, '.next/standalone');
    writeFile(path.join(root, 'node_modules/discord.js/package.json'), JSON.stringify({
      name: 'discord.js',
      main: './src/index.js',
      dependencies: {
        '@discordjs/util': '^1.0.0',
        'discord-api-types': '^0.37.0',
        '@types/node': '^20.0.0',
      },
    }));
    writeFile(path.join(root, 'node_modules/discord.js/src/index.js'), 'module.exports = require("@discordjs/util");');
    writeFile(path.join(root, 'node_modules/discord.js/src/index.js.map'), 'sourcemap');
    writeFile(path.join(root, 'node_modules/@discordjs/util/package.json'), JSON.stringify({
      name: '@discordjs/util',
      main: './dist/index.js',
    }));
    writeFile(path.join(root, 'node_modules/@discordjs/util/dist/index.js'), 'module.exports = require("discord-api-types/v10");');
    writeFile(path.join(root, 'node_modules/discord-api-types/package.json'), JSON.stringify({
      name: 'discord-api-types',
    }));
    writeFile(path.join(root, 'node_modules/discord-api-types/v10.js'), 'module.exports = { ok: true };');
    writeFile(path.join(root, 'node_modules/@types/node/package.json'), JSON.stringify({ name: '@types/node' }));
    writeFile(path.join(root, 'node_modules/@types/node/index.d.ts'), 'declare const x: number;');

    // Simulate Next.js tracing only discord.js/package.json into standalone.
    writeFile(path.join(standalone, 'node_modules/discord.js/package.json'), JSON.stringify({
      name: 'discord.js',
      main: './src/index.js',
    }));

    const result = ensureStandaloneDeps(root, standalone, [{ name: 'discord.js', recursive: true }]);
    assert.equal(result.packages, 3);
    assert.ok(fs.existsSync(path.join(standalone, 'node_modules/discord.js/src/index.js')));
    assert.equal(fs.existsSync(path.join(standalone, 'node_modules/discord.js/src/index.js.map')), false);
    assert.ok(fs.existsSync(path.join(standalone, 'node_modules/@discordjs/util/dist/index.js')));
    assert.ok(fs.existsSync(path.join(standalone, 'node_modules/discord-api-types/v10.js')));
    assert.equal(fs.existsSync(path.join(standalone, 'node_modules/@types/node')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ensureStandaloneDeps copies only requested pdfjs-dist entries', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-standalone-pdfjs-'));
  try {
    const root = path.join(tmp, 'repo');
    const standalone = path.join(root, '.next/standalone');
    writeFile(path.join(root, 'node_modules/pdfjs-dist/package.json'), JSON.stringify({ name: 'pdfjs-dist' }));
    writeFile(path.join(root, 'node_modules/pdfjs-dist/build/pdf.mjs'), 'export const ok = true;');
    writeFile(path.join(root, 'node_modules/pdfjs-dist/build/pdf.mjs.map'), 'sourcemap');
    writeFile(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'), 'export const legacy = true;');
    writeFile(path.join(root, 'node_modules/pdfjs-dist/web/viewer.mjs'), 'export const viewer = true;');
    writeFile(path.join(standalone, 'node_modules/pdfjs-dist/package.json'), JSON.stringify({ name: 'pdfjs-dist' }));

    ensureStandaloneDeps(root, standalone, [
      { name: 'pdfjs-dist', recursive: false, includeEntries: ['package.json', 'build', 'legacy'] },
    ]);

    assert.ok(fs.existsSync(path.join(standalone, 'node_modules/pdfjs-dist/build/pdf.mjs')));
    assert.ok(fs.existsSync(path.join(standalone, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')));
    assert.equal(fs.existsSync(path.join(standalone, 'node_modules/pdfjs-dist/build/pdf.mjs.map')), false);
    assert.equal(fs.existsSync(path.join(standalone, 'node_modules/pdfjs-dist/web/viewer.mjs')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('checkStandaloneLoads passes on complete standalone and fails on missing entries', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-standalone-loads-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const standalone = path.join(tmp, 'standalone');
    writeFile(
      path.join(standalone, 'node_modules/ws/package.json'),
      JSON.stringify({ name: 'ws', main: 'index.js', exports: { '.': { import: './wrapper.mjs', require: './index.js' } } }),
    );
    writeFile(path.join(standalone, 'node_modules/ws/index.js'), 'module.exports = function WS() {};');
    writeFile(path.join(standalone, 'node_modules/ws/wrapper.mjs'), 'export default function WS() {};');

    const hashedDir = path.join(standalone, '.next/node_modules');
    fs.mkdirSync(hashedDir, { recursive: true });
    fs.symlinkSync(
      process.platform === 'win32' ? path.join(standalone, 'node_modules/ws') : '../../node_modules/ws',
      path.join(hashedDir, 'ws-deadbeef'),
      linkType,
    );

    assert.deepEqual(checkStandaloneLoads(standalone), ['ws-deadbeef']);

    fs.rmSync(path.join(standalone, 'node_modules/ws/index.js'));
    assert.throws(
      () => checkStandaloneLoads(standalone),
      /Load verification failed/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
