import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { copyBetterSqlite3Prebuilds } from '../../../scripts/copy-better-sqlite3-prebuilds.mjs';

test('copies every better-sqlite3 prebuild into Next standalone package directories', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-sqlite-bindings-'));
  const rootModules = path.join(tempRoot, 'root-modules');
  const standaloneRoot = path.join(tempRoot, 'standalone');
  const sourcePrebuilds = path.join(rootModules, 'better-sqlite3', 'prebuilds');
  const hashedPackage = path.join(
    standaloneRoot,
    '.next',
    'node_modules',
    'better-sqlite3-testhash',
  );

  try {
    fs.mkdirSync(sourcePrebuilds, { recursive: true });
    fs.writeFileSync(path.join(sourcePrebuilds, 'darwin-arm64.node'), 'arm64-binding');
    fs.writeFileSync(path.join(sourcePrebuilds, 'darwin-x64.node'), 'x64-binding');
    fs.mkdirSync(path.join(hashedPackage, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(hashedPackage, 'lib', 'binding.js'), 'binding-loader');
    fs.mkdirSync(path.join(hashedPackage, 'prebuilds'), { recursive: true });
    fs.writeFileSync(
      path.join(hashedPackage, 'prebuilds', 'darwin-arm64.node'),
      'stale-arm64-binding',
    );

    copyBetterSqlite3Prebuilds(rootModules, standaloneRoot);

    assert.equal(
      fs.readFileSync(path.join(hashedPackage, 'prebuilds', 'darwin-arm64.node'), 'utf8'),
      'arm64-binding',
    );
    assert.equal(
      fs.readFileSync(path.join(hashedPackage, 'prebuilds', 'darwin-x64.node'), 'utf8'),
      'x64-binding',
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
