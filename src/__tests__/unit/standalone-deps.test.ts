import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseDocument } from 'yaml';
import { ensureStandaloneDeps, remapStandaloneHashedEntries } from '../../../scripts/ensure-standalone-deps.mjs';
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

test('checkStandaloneLoads isolates from ancestor node_modules so missing regex fails', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-standalone-isolate-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    // Ancestor repo has `regex`, but standalone copy does NOT.
    const repo = path.join(tmp, 'repo');
    writeFile(path.join(repo, 'node_modules/regex/package.json'), JSON.stringify({
      name: 'regex',
      type: 'module',
      exports: { './internals': './src/internals.js' },
    }));
    writeFile(path.join(repo, 'node_modules/regex/src/internals.js'), 'export const leaked = true;');

    const standalone = path.join(repo, '.next/standalone');
    writeFile(path.join(standalone, 'node_modules/@lobehub/ui/node_modules/shiki/package.json'), JSON.stringify({
      name: 'shiki',
      type: 'module',
      main: './dist/index.mjs',
    }));
    writeFile(path.join(standalone, 'node_modules/@lobehub/ui/node_modules/shiki/dist/index.mjs'), 'import "regex/internals"; export const ok = true;');
    writeFile(path.join(standalone, 'node_modules/@lobehub/ui/node_modules/@shikijs/engine-oniguruma/dist/index.mjs'), 'export default {};');

    const hashedDir = path.join(standalone, '.next/node_modules');
    fs.mkdirSync(hashedDir, { recursive: true });
    fs.symlinkSync(
      process.platform === 'win32'
        ? path.join(standalone, 'node_modules/@lobehub/ui/node_modules/shiki')
        : '../../node_modules/@lobehub/ui/node_modules/shiki',
      path.join(hashedDir, 'shiki-8a3c21e9a4d44aee'),
      linkType,
    );

    assert.throws(
      () => checkStandaloneLoads(standalone),
      /Load verification failed/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('checkStandaloneLoads fails when a server-referenced hashed entry directory is missing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-standalone-missing-ref-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const standalone = path.join(tmp, 'standalone');
    writeFile(path.join(standalone, 'node_modules/ws/package.json'), JSON.stringify({ name: 'ws', main: 'index.js' }));
    writeFile(path.join(standalone, 'node_modules/ws/index.js'), 'module.exports = {};');
    writeFile(path.join(standalone, 'node_modules/ws/wrapper.mjs'), 'export default {};');

    const hashedDir = path.join(standalone, '.next/node_modules');
    fs.mkdirSync(hashedDir, { recursive: true });
    fs.symlinkSync(
      process.platform === 'win32' ? path.join(standalone, 'node_modules/ws') : '../../node_modules/ws',
      path.join(hashedDir, 'ws-a972e7ffa40ff725'),
      linkType,
    );

    // Server chunk references both ws and a removed discord.js hashed entry.
    writeFile(
      path.join(standalone, '.next/server/chunks/test.js'),
      'module.exports = [require("ws-a972e7ffa40ff725"), () => import("discord.js-90dd04cc1a88279b")];',
    );

    assert.throws(
      () => checkStandaloneLoads(standalone),
      /Missing 1 referenced hashed entry\/entries.*discord\.js-90dd04cc1a88279b/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('electron-builder.yml does not copy redundant top-level sharp or @img into extraResources', () => {
  const builderYaml = fs.readFileSync(path.resolve('electron-builder.yml'), 'utf8');
  const doc = parseDocument(builderYaml);
  assert.equal(doc.errors.length, 0);
  const config = doc.toJS() as { extraResources?: Array<{ from?: string; to?: string }> };
  const extra = config.extraResources ?? [];
  const forbidden = extra.filter((entry) => (
    entry.to === 'node_modules/sharp/'
    || entry.to === 'node_modules/@img/'
    || entry.from === 'node_modules/sharp/'
    || entry.from === 'node_modules/@img/'
  ));
  assert.deepEqual(forbidden, []);
});

test('checkStandaloneLoads remaps absolute internal links inside the isolated copy', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-standalone-abs-internal-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const standalone = path.join(tmp, 'standalone');
    const discordDir = path.join(standalone, 'node_modules/discord.js');
    const utilDir = path.join(standalone, 'node_modules/@discordjs/util');
    writeFile(path.join(discordDir, 'package.json'), JSON.stringify({ name: 'discord.js', main: './src/index.js' }));
    writeFile(path.join(discordDir, 'src/index.js'), 'module.exports = require("@discordjs/util");');
    writeFile(path.join(utilDir, 'package.json'), JSON.stringify({ name: '@discordjs/util', main: './dist/index.js' }));
    writeFile(path.join(utilDir, 'dist/index.js'), 'module.exports = { ok: true };');

    const hashedDir = path.join(standalone, '.next/node_modules');
    fs.mkdirSync(hashedDir, { recursive: true });
    // Absolute symlink/junction pointing to a directory inside the same standalone root.
    fs.symlinkSync(
      fs.realpathSync(discordDir),
      path.join(hashedDir, 'discord.js-90dd04cc1a88279b'),
      linkType,
    );

    assert.deepEqual(checkStandaloneLoads(standalone), ['discord.js-90dd04cc1a88279b']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('checkStandaloneLoads rejects symlinks pointing outside standalone', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-standalone-abs-external-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const externalPkg = path.join(tmp, 'external/discord.js');
    writeFile(path.join(externalPkg, 'package.json'), JSON.stringify({ name: 'discord.js', main: './src/index.js' }));
    writeFile(path.join(externalPkg, 'src/index.js'), 'module.exports = { escaped: true };');

    const standalone = path.join(tmp, 'standalone');
    const hashedDir = path.join(standalone, '.next/node_modules');
    fs.mkdirSync(hashedDir, { recursive: true });
    fs.symlinkSync(
      fs.realpathSync(externalPkg),
      path.join(hashedDir, 'discord.js-90dd04cc1a88279b'),
      linkType,
    );

    assert.throws(
      () => checkStandaloneLoads(standalone),
      /Symlink escapes standalone directory.*discord\.js-90dd04cc1a88279b/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('checkStandaloneLoads rejects non-entry transitive dependency links escaping standalone', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-standalone-ext-dep-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const repo = path.join(tmp, 'repo');
    const repoRegex = path.join(repo, 'node_modules/regex');
    writeFile(path.join(repoRegex, 'package.json'), JSON.stringify({ name: 'regex' }));
    writeFile(path.join(repoRegex, 'src/internals.js'), 'export const leaked = true;');

    const standalone = path.join(repo, '.next/standalone');
    writeFile(path.join(standalone, 'node_modules/ws/package.json'), JSON.stringify({ name: 'ws', main: 'index.js' }));
    writeFile(path.join(standalone, 'node_modules/ws/index.js'), 'module.exports = {};');
    writeFile(path.join(standalone, 'node_modules/ws/wrapper.mjs'), 'export default {};');

    // Non-entry transitive dependency symlink pointing outside standalone.
    fs.symlinkSync(
      fs.realpathSync(repoRegex),
      path.join(standalone, 'node_modules/regex'),
      linkType,
    );

    const hashedDir = path.join(standalone, '.next/node_modules');
    fs.mkdirSync(hashedDir, { recursive: true });
    fs.symlinkSync(
      process.platform === 'win32' ? path.join(standalone, 'node_modules/ws') : '../../node_modules/ws',
      path.join(hashedDir, 'ws-a972e7ffa40ff725'),
      linkType,
    );

    assert.throws(
      () => checkStandaloneLoads(standalone),
      /Symlink escapes standalone directory.*regex/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('checkStandaloneLoads rejects broken symlinks inside standalone', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-standalone-broken-link-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const standalone = path.join(tmp, 'standalone');
    writeFile(path.join(standalone, 'node_modules/ws/package.json'), JSON.stringify({ name: 'ws', main: 'index.js' }));
    writeFile(path.join(standalone, 'node_modules/ws/index.js'), 'module.exports = {};');
    writeFile(path.join(standalone, 'node_modules/ws/wrapper.mjs'), 'export default {};');

    // Dangling link inside standalone/node_modules.
    fs.symlinkSync(
      path.join(tmp, 'does-not-exist'),
      path.join(standalone, 'node_modules/broken-link'),
      linkType,
    );

    const hashedDir = path.join(standalone, '.next/node_modules');
    fs.mkdirSync(hashedDir, { recursive: true });
    fs.symlinkSync(
      process.platform === 'win32' ? path.join(standalone, 'node_modules/ws') : '../../node_modules/ws',
      path.join(hashedDir, 'ws-a972e7ffa40ff725'),
      linkType,
    );

    assert.throws(
      () => checkStandaloneLoads(standalone),
      /Broken symlink in standalone.*broken-link/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function assertRemapsAllSevenEntries(mode: 'darwin' | 'win32') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `zerone-remap-7-${mode}-`));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const repo = path.join(tmp, 'repo');
    const standalone = path.join(repo, '.next/standalone');
    const hashedRoot = path.join(standalone, '.next/node_modules');

    const entries: Array<{
      hashed: string;
      relSubpath: string;
      pkg: Record<string, unknown>;
      files: Record<string, string>;
    }> = [
        {
          hashed: '@zerone-agent/agent-sdk-fab0d674d6c84cca',
          relSubpath: '@zerone-agent/agent-sdk',
          pkg: { name: '@zerone-agent/agent-sdk', version: '4.3.0', type: 'module', main: './dist/index.js' },
          files: { 'dist/index.js': 'export const ok = true;\n' },
        },
        {
          hashed: 'better-sqlite3-90e2652d1716b047',
          relSubpath: 'better-sqlite3',
          pkg: { name: 'better-sqlite3', version: '13.0.3', main: './lib/index.js' },
          files: { 'lib/index.js': 'module.exports = function DB() {};\n' },
        },
        {
          hashed: 'discord.js-90dd04cc1a88279b',
          relSubpath: 'discord.js',
          pkg: { name: 'discord.js', version: '14.25.1', main: './src/index.js' },
          files: { 'src/index.js': 'module.exports = require("@discordjs/util");\n' },
        },
        {
          hashed: 'pdfjs-dist-29912611d2e8a9df',
          relSubpath: 'pdfjs-dist',
          pkg: { name: 'pdfjs-dist', version: '6.5.438', main: 'build/pdf.mjs' },
          files: {
            'build/pdf.mjs': 'export const pdf = true;\n',
            'legacy/build/pdf.mjs': 'export const legacyPdf = true;\n',
          },
        },
        {
          hashed: 'sharp-20c6a5da84e2135f',
          relSubpath: 'sharp',
          pkg: { name: 'sharp', version: '0.35.4', main: './dist/index.cjs' },
          files: { 'dist/index.cjs': 'module.exports = function sharp() {};\n' },
        },
        {
          hashed: 'shiki-8a3c21e9a4d44aee',
          relSubpath: '@lobehub/ui/node_modules/shiki',
          pkg: { name: 'shiki', version: '4.3.1', type: 'module', main: './dist/index.mjs' },
          files: { 'dist/index.mjs': 'export { engineVersion } from "@shikijs/engine-oniguruma";\n' },
        },
        {
          hashed: 'ws-a972e7ffa40ff725',
          relSubpath: 'ws',
          pkg: {
            name: 'ws',
            version: '8.21.2',
            main: 'index.js',
            exports: { '.': { import: './wrapper.mjs', require: './index.js' } },
          },
          files: {
            'index.js': 'module.exports = function WS() {};\n',
            'wrapper.mjs': 'export default function WS() {};\n',
          },
        },
      ];

      // Sibling dependencies required by discord.js and nested shiki inside standalone only.
      writeFile(path.join(standalone, 'node_modules/@discordjs/util/package.json'), '{"name":"@discordjs/util","version":"1.2.0","main":"./dist/index.js"}');
      writeFile(path.join(standalone, 'node_modules/@discordjs/util/dist/index.js'), 'module.exports = { util: true };\n');
      writeFile(path.join(standalone, 'node_modules/@lobehub/ui/node_modules/@shikijs/engine-oniguruma/package.json'), '{"name":"@shikijs/engine-oniguruma","version":"4.3.1","type":"module","main":"./dist/index.mjs"}');
      writeFile(path.join(standalone, 'node_modules/@lobehub/ui/node_modules/@shikijs/engine-oniguruma/dist/index.mjs'), 'export const engineVersion = "4.3.1";\n');

      for (const item of entries) {
        const repoPkgDir = path.join(repo, 'node_modules', item.relSubpath);
        const standalonePkgDir = path.join(standalone, 'node_modules', item.relSubpath);
        writeFile(path.join(repoPkgDir, 'package.json'), JSON.stringify(item.pkg));
        writeFile(path.join(standalonePkgDir, 'package.json'), JSON.stringify(item.pkg));
        for (const [relFile, content] of Object.entries(item.files)) {
          writeFile(path.join(standalonePkgDir, relFile), content);
        }
        const hashedPath = path.join(hashedRoot, item.hashed);
        fs.mkdirSync(path.dirname(hashedPath), { recursive: true });
        // Simulate Windows Next.js junction pointing back to <repo>/node_modules/...
        fs.symlinkSync(fs.realpathSync(repoPkgDir), hashedPath, linkType);
      }

      const remapped = remapStandaloneHashedEntries(repo, standalone, { platform: mode });
      assert.equal(remapped, 7);

      // Delete source <repo>/node_modules completely — standalone must remain 7/7 loadable.
      fs.rmSync(path.join(repo, 'node_modules'), { recursive: true, force: true });

      const shikiHashed = path.join(hashedRoot, 'shiki-8a3c21e9a4d44aee');
      if (mode === 'win32') {
        assert.equal(fs.lstatSync(shikiHashed).isSymbolicLink(), false);
        assert.equal(fs.lstatSync(path.join(hashedRoot, '@zerone-agent/agent-sdk-fab0d674d6c84cca')).isSymbolicLink(), false);
      } else {
        assert.equal(fs.lstatSync(shikiHashed).isSymbolicLink(), true);
        assert.equal(path.isAbsolute(fs.readlinkSync(shikiHashed)), false);
      }

    const loaded = checkStandaloneLoads(standalone);
    assert.equal(loaded.length, 7);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('remapStandaloneHashedEntries remaps all 7 source node_modules links inside standalone (win32)', () => {
  assertRemapsAllSevenEntries('win32');
});

test(
  'remapStandaloneHashedEntries remaps all 7 source node_modules links inside standalone (darwin)',
  { skip: process.platform === 'win32' },
  () => {
    assertRemapsAllSevenEntries('darwin');
  },
);

test('remapStandaloneHashedEntries rejects mismatched standalone package version', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-remap-mismatch-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const repo = path.join(tmp, 'repo');
    const standalone = path.join(repo, '.next/standalone');
    const repoPkg = path.join(repo, 'node_modules/discord.js');
    const standalonePkg = path.join(standalone, 'node_modules/discord.js');
    writeFile(path.join(repoPkg, 'package.json'), '{"name":"discord.js","version":"14.25.1"}');
    writeFile(path.join(standalonePkg, 'package.json'), '{"name":"discord.js","version":"14.99.0"}');

    const hashedPath = path.join(standalone, '.next/node_modules/discord.js-90dd04cc1a88279b');
    fs.mkdirSync(path.dirname(hashedPath), { recursive: true });
    fs.symlinkSync(fs.realpathSync(repoPkg), hashedPath, linkType);

    assert.throws(
      () => remapStandaloneHashedEntries(repo, standalone),
      /Package mismatch for discord\.js-90dd04cc1a88279b/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
