import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyStandaloneNextNodeModules } from '../../../scripts/after-pack.mjs';

function writeFile(filePath: string, content = 'ok') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

test('verifyStandaloneNextNodeModules passes when all entries are copied', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-after-pack-'));
  try {
    const projectDir = path.join(tmp, 'proj');
    const resourcesDir = path.join(tmp, 'resources');
    writeFile(path.join(projectDir, '.next/standalone/.next/node_modules/better-sqlite3-90e2652d1716b047/index.js'));
    writeFile(path.join(projectDir, '.next/standalone/.next/node_modules/sharp-abc123/index.js'));
    writeFile(path.join(resourcesDir, 'standalone/.next/node_modules/better-sqlite3-90e2652d1716b047/index.js'));
    writeFile(path.join(resourcesDir, 'standalone/.next/node_modules/sharp-abc123/index.js'));

    const verified = verifyStandaloneNextNodeModules(projectDir, resourcesDir);
    assert.deepEqual(verified.sort(), ['better-sqlite3-90e2652d1716b047', 'sharp-abc123']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyStandaloneNextNodeModules throws when packaged directory is missing entries', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-after-pack-'));
  try {
    const projectDir = path.join(tmp, 'proj');
    const resourcesDir = path.join(tmp, 'resources');
    writeFile(path.join(projectDir, '.next/standalone/.next/node_modules/better-sqlite3-90e2652d1716b047/index.js'));
    writeFile(path.join(projectDir, '.next/standalone/.next/node_modules/sharp-abc123/index.js'));

    assert.throws(
      () => verifyStandaloneNextNodeModules(projectDir, resourcesDir),
      /Missing 2 entry\/entries in standalone\/\.next\/node_modules/,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyStandaloneNextNodeModules catches missing or broken scoped symlinks', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-after-pack-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const projectDir = path.join(tmp, 'proj');
    const resourcesDir = path.join(tmp, 'resources');
    const realPkgDir = path.join(projectDir, '.next/standalone/node_modules/@zerone-agent/agent-sdk');
    writeFile(path.join(realPkgDir, 'index.js'));
    const srcScoped = path.join(projectDir, '.next/standalone/.next/node_modules/@zerone-agent');
    fs.mkdirSync(srcScoped, { recursive: true });
    fs.symlinkSync(
      process.platform === 'win32' ? realPkgDir : '../../../node_modules/@zerone-agent/agent-sdk',
      path.join(srcScoped, 'agent-sdk-fab0d674d6c84cca'),
      linkType,
    );

    // Empty @zerone-agent scope dir in packaged output must fail.
    fs.mkdirSync(path.join(resourcesDir, 'standalone/.next/node_modules/@zerone-agent'), { recursive: true });
    assert.throws(
      () => verifyStandaloneNextNodeModules(projectDir, resourcesDir),
      /@zerone-agent\/agent-sdk-fab0d674d6c84cca/,
    );

    // Broken symlink in packaged output must also fail.
    const dstLink = path.join(resourcesDir, 'standalone/.next/node_modules/@zerone-agent/agent-sdk-fab0d674d6c84cca');
    const missingTarget = path.join(tmp, 'nonexistent-sdk');
    fs.symlinkSync(
      process.platform === 'win32' ? missingTarget : '../../../node_modules/@zerone-agent/agent-sdk',
      dstLink,
      linkType,
    );
    assert.throws(
      () => verifyStandaloneNextNodeModules(projectDir, resourcesDir),
      /@zerone-agent\/agent-sdk-fab0d674d6c84cca/,
    );

    // Valid target inside resourcesDir makes verification pass.
    if (process.platform === 'win32') {
      // On Windows, fs.rmSync silently leaves broken junctions behind; unlinkSync removes them reliably.
      fs.unlinkSync(dstLink);
      const dstReal = path.join(resourcesDir, 'standalone/node_modules/@zerone-agent/agent-sdk');
      writeFile(path.join(dstReal, 'index.js'));
      fs.symlinkSync(dstReal, dstLink, 'junction');
    } else {
      writeFile(path.join(resourcesDir, 'standalone/node_modules/@zerone-agent/agent-sdk/index.js'));
    }
    assert.deepEqual(
      verifyStandaloneNextNodeModules(projectDir, resourcesDir),
      ['@zerone-agent/agent-sdk-fab0d674d6c84cca'],
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyStandaloneNextNodeModules materializes external links so output survives source removal', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-after-pack-ext-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const projectDir = path.join(tmp, 'source-repo');
    const resourcesDir = path.join(tmp, 'packaged-resources');
    const externalPkg = path.join(projectDir, 'node_modules/@zerone-agent/agent-sdk');
    writeFile(path.join(externalPkg, 'index.js'), 'module.exports = "ok";');

    const srcScoped = path.join(projectDir, '.next/standalone/.next/node_modules/@zerone-agent');
    fs.mkdirSync(srcScoped, { recursive: true });
    fs.symlinkSync(externalPkg, path.join(srcScoped, 'agent-sdk-fab0d674d6c84cca'), linkType);

    const dstScoped = path.join(resourcesDir, 'standalone/.next/node_modules/@zerone-agent');
    fs.mkdirSync(dstScoped, { recursive: true });
    const dstEntry = path.join(dstScoped, 'agent-sdk-fab0d674d6c84cca');
    // Simulate builder-util copying the absolute link/junction pointing back to source-repo.
    fs.symlinkSync(externalPkg, dstEntry, linkType);

    assert.deepEqual(
      verifyStandaloneNextNodeModules(projectDir, resourcesDir),
      ['@zerone-agent/agent-sdk-fab0d674d6c84cca'],
    );

    // Must now be a real directory inside resourcesDir, not a link to source-repo.
    assert.equal(fs.lstatSync(dstEntry).isSymbolicLink(), false);
    const realDst = fs.realpathSync(dstEntry);
    const realRes = fs.realpathSync(resourcesDir);
    assert.ok(!path.relative(realRes, realDst).startsWith('..'));

    // Removing the entire source directory must leave the packaged file readable.
    fs.rmSync(projectDir, { recursive: true, force: true });
    assert.equal(fs.readFileSync(path.join(dstEntry, 'index.js'), 'utf8'), 'module.exports = "ok";');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyStandaloneNextNodeModules relinks nested standalone targets instead of flattening them', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-after-pack-relink-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const projectDir = path.join(tmp, 'source-repo');
    const resourcesDir = path.join(tmp, 'packaged-resources');
    const srcNestedShiki = path.join(projectDir, '.next/standalone/node_modules/@lobehub/ui/node_modules/shiki');
    const dstNestedShiki = path.join(resourcesDir, 'standalone/node_modules/@lobehub/ui/node_modules/shiki');
    const dstNestedEngine = path.join(resourcesDir, 'standalone/node_modules/@lobehub/ui/node_modules/@shikijs/engine-oniguruma');
    const shikiPkg = '{"name":"shiki","version":"4.3.1","type":"module","main":"./dist/index.mjs"}';
    writeFile(path.join(srcNestedShiki, 'package.json'), shikiPkg);
    writeFile(path.join(dstNestedShiki, 'package.json'), shikiPkg);
    writeFile(
      path.join(dstNestedShiki, 'dist/index.mjs'),
      'export { engineVersion } from "@shikijs/engine-oniguruma";\n',
    );
    writeFile(
      path.join(dstNestedEngine, 'package.json'),
      '{"name":"@shikijs/engine-oniguruma","version":"4.3.1","type":"module","main":"./dist/index.mjs"}',
    );
    writeFile(path.join(dstNestedEngine, 'dist/index.mjs'), 'export const engineVersion = "4.3.1";\n');

    const srcLink = path.join(projectDir, '.next/standalone/.next/node_modules/shiki-8a3c21e9a4d44aee');
    fs.mkdirSync(path.dirname(srcLink), { recursive: true });
    fs.symlinkSync(srcNestedShiki, srcLink, linkType);

    const dstLink = path.join(resourcesDir, 'standalone/.next/node_modules/shiki-8a3c21e9a4d44aee');
    fs.mkdirSync(path.dirname(dstLink), { recursive: true });
    // Simulate Windows junction / external symlink pointing back to source-repo's .next/standalone.
    fs.symlinkSync(srcNestedShiki, dstLink, linkType);

    assert.deepEqual(
      verifyStandaloneNextNodeModules(projectDir, resourcesDir),
      ['shiki-8a3c21e9a4d44aee'],
    );

    if (process.platform === 'win32') {
      // On Windows, nested targets become zero-symlink relative re-export shim directories
      // without referencing the build-time projectDir.
      assert.equal(fs.lstatSync(dstLink).isSymbolicLink(), false);
      const shimCode = fs.readFileSync(path.join(dstLink, 'index.mjs'), 'utf8');
      assert.ok(shimCode.includes('../../../node_modules/@lobehub/ui/node_modules/shiki/dist/index.mjs'));
      assert.equal(shimCode.includes(projectDir), false);
    } else {
      // On POSIX, must remain a relative symlink pointing to the packaged nested target inside resourcesDir,
      // preserving sibling @shikijs/engine-oniguruma resolution.
      assert.equal(fs.lstatSync(dstLink).isSymbolicLink(), true);
      assert.equal(path.isAbsolute(fs.readlinkSync(dstLink)), false);
      assert.equal(fs.realpathSync(dstLink), fs.realpathSync(dstNestedShiki));
    }

    // Deleting source-repo and moving resourcesDir must keep the entry valid and loadable.
    fs.rmSync(projectDir, { recursive: true, force: true });
    const movedResources = path.join(tmp, 'relocated-resources');
    fs.renameSync(resourcesDir, movedResources);
    const movedLink = path.join(movedResources, 'standalone/.next/node_modules/shiki-8a3c21e9a4d44aee');
    const movedEntry = process.platform === 'win32'
      ? path.join(movedLink, 'index.mjs')
      : path.join(movedLink, 'dist/index.mjs');
    const loaded = await import(pathToFileURL(movedEntry).href);
    assert.equal(loaded.engineVersion, '4.3.1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyStandaloneNextNodeModules writes portable relative shim for nested targets on win32', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-after-pack-win-shim-'));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    const projectDir = path.join(tmp, 'source-repo');
    const resourcesDir = path.join(tmp, 'packaged-resources');
    const srcNestedShiki = path.join(projectDir, '.next/standalone/node_modules/@lobehub/ui/node_modules/shiki');
    const dstNestedShiki = path.join(resourcesDir, 'standalone/node_modules/@lobehub/ui/node_modules/shiki');
    const dstNestedEngine = path.join(resourcesDir, 'standalone/node_modules/@lobehub/ui/node_modules/@shikijs/engine-oniguruma');
    writeFile(path.join(srcNestedShiki, 'package.json'), '{"name":"shiki","version":"4.3.1","type":"module","main":"./dist/index.mjs"}');
    writeFile(path.join(dstNestedShiki, 'package.json'), '{"name":"shiki","version":"4.3.1","type":"module","main":"./dist/index.mjs"}');
    writeFile(
      path.join(dstNestedShiki, 'dist/index.mjs'),
      'export { engineVersion } from "@shikijs/engine-oniguruma";\n',
    );
    writeFile(path.join(dstNestedEngine, 'package.json'), '{"name":"@shikijs/engine-oniguruma","version":"4.3.1","type":"module","main":"./dist/index.mjs"}');
    writeFile(path.join(dstNestedEngine, 'dist/index.mjs'), 'export const engineVersion = "4.3.1";\n');

    const srcLink = path.join(projectDir, '.next/standalone/.next/node_modules/shiki-8a3c21e9a4d44aee');
    fs.mkdirSync(path.dirname(srcLink), { recursive: true });
    fs.symlinkSync(srcNestedShiki, srcLink, linkType);

    const dstLink = path.join(resourcesDir, 'standalone/.next/node_modules/shiki-8a3c21e9a4d44aee');
    fs.mkdirSync(path.dirname(dstLink), { recursive: true });
    fs.symlinkSync(srcNestedShiki, dstLink, linkType);

    assert.deepEqual(
      verifyStandaloneNextNodeModules(projectDir, resourcesDir, { platform: 'win32' }),
      ['shiki-8a3c21e9a4d44aee'],
    );

    // Must be a real directory (no symlink / absolute junction).
    assert.equal(fs.lstatSync(dstLink).isSymbolicLink(), false);
    const shimCode = fs.readFileSync(path.join(dstLink, 'index.mjs'), 'utf8');
    assert.ok(shimCode.startsWith('export * from "../../../node_modules/@lobehub/ui/node_modules/shiki/dist/index.mjs"'));

    // Deleting source-repo and relocating resourcesDir must leave the shim loadable.
    fs.rmSync(projectDir, { recursive: true, force: true });
    const movedResources = path.join(tmp, 'moved-win-resources');
    fs.renameSync(resourcesDir, movedResources);
    const movedShim = path.join(movedResources, 'standalone/.next/node_modules/shiki-8a3c21e9a4d44aee/index.mjs');
    const loaded = await import(pathToFileURL(movedShim).href);
    assert.equal(loaded.engineVersion, '4.3.1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
