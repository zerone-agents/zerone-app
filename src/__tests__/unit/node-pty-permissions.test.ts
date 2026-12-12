import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { fixNodePtyPermissions } from '../../../scripts/fix-node-pty-permissions.mjs';

function withNodeModulesFixture(run: (nodeModulesDir: string) => void): void {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-node-pty-permissions-'));
  const nodeModulesDir = path.join(tempRoot, 'node_modules');

  try {
    run(nodeModulesDir);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function writeHelper(relativePath: string, nodeModulesDir: string): string {
  const helperPath = path.join(nodeModulesDir, 'node-pty', relativePath);
  fs.mkdirSync(path.dirname(helperPath), { recursive: true });
  fs.writeFileSync(helperPath, 'spawn-helper');
  fs.chmodSync(helperPath, 0o644);
  return helperPath;
}

test('node-pty permission repair makes prebuild and release helpers executable idempotently', () => {
  withNodeModulesFixture((nodeModulesDir) => {
    const helpers = [
      writeHelper(path.join('prebuilds', 'darwin-arm64', 'spawn-helper'), nodeModulesDir),
      writeHelper(path.join('prebuilds', 'darwin-x64', 'spawn-helper'), nodeModulesDir),
      writeHelper(path.join('build', 'Release', 'spawn-helper'), nodeModulesDir),
    ];

    fixNodePtyPermissions(nodeModulesDir, 'darwin');

    for (const helperPath of helpers) {
      assert.equal(fs.statSync(helperPath).mode & 0o777, 0o755);
    }

    fixNodePtyPermissions(nodeModulesDir, 'darwin');

    for (const helperPath of helpers) {
      assert.equal(fs.statSync(helperPath).mode & 0o777, 0o755);
    }
  });
});

test('node-pty permission repair tolerates missing packages and helpers', () => {
  withNodeModulesFixture((nodeModulesDir) => {
    assert.doesNotThrow(() => fixNodePtyPermissions(nodeModulesDir, 'darwin'));

    fs.mkdirSync(path.join(nodeModulesDir, 'node-pty', 'prebuilds', 'darwin-arm64'), {
      recursive: true,
    });
    assert.doesNotThrow(() => fixNodePtyPermissions(nodeModulesDir, 'darwin'));
  });
});

test('node-pty permission repair is a no-op outside macOS', () => {
  withNodeModulesFixture((nodeModulesDir) => {
    const helperPath = writeHelper(
      path.join('prebuilds', 'linux-x64', 'spawn-helper'),
      nodeModulesDir,
    );

    fixNodePtyPermissions(nodeModulesDir, 'linux');

    assert.equal(fs.statSync(helperPath).mode & 0o777, 0o644);
  });
});
