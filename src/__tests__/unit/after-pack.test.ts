import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  try {
    const projectDir = path.join(tmp, 'proj');
    const resourcesDir = path.join(tmp, 'resources');
    const realPkg = path.join(projectDir, '.next/standalone/node_modules/@zerone-agent/agent-sdk/index.js');
    writeFile(realPkg);
    const srcScoped = path.join(projectDir, '.next/standalone/.next/node_modules/@zerone-agent');
    fs.mkdirSync(srcScoped, { recursive: true });
    fs.symlinkSync('../../../node_modules/@zerone-agent/agent-sdk', path.join(srcScoped, 'agent-sdk-fab0d674d6c84cca'));

    // Empty @zerone-agent scope dir in packaged output must fail.
    fs.mkdirSync(path.join(resourcesDir, 'standalone/.next/node_modules/@zerone-agent'), { recursive: true });
    assert.throws(
      () => verifyStandaloneNextNodeModules(projectDir, resourcesDir),
      /@zerone-agent\/agent-sdk-fab0d674d6c84cca/,
    );

    // Broken symlink in packaged output must also fail.
    const dstLink = path.join(resourcesDir, 'standalone/.next/node_modules/@zerone-agent/agent-sdk-fab0d674d6c84cca');
    fs.symlinkSync('../../../node_modules/@zerone-agent/agent-sdk', dstLink);
    assert.throws(
      () => verifyStandaloneNextNodeModules(projectDir, resourcesDir),
      /@zerone-agent\/agent-sdk-fab0d674d6c84cca/,
    );

    // Valid target makes verification pass.
    writeFile(path.join(resourcesDir, 'standalone/node_modules/@zerone-agent/agent-sdk/index.js'));
    assert.deepEqual(
      verifyStandaloneNextNodeModules(projectDir, resourcesDir),
      ['@zerone-agent/agent-sdk-fab0d674d6c84cca'],
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
