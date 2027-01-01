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
