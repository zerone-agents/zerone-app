import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { fixNodePtyPermissions } from '../../../scripts/fix-node-pty-permissions.mjs';

function withNodePtyFixture(run: (packageDir: string) => void): void {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-node-pty-permissions-'));
  const packageDir = path.join(tempRoot, 'node-pty');

  try {
    run(packageDir);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function writeHelper(relativePath: string, packageDir: string): string {
  const helperPath = path.join(packageDir, relativePath);
  fs.mkdirSync(path.dirname(helperPath), { recursive: true });
  fs.writeFileSync(helperPath, 'spawn-helper');
  fs.chmodSync(helperPath, 0o644);
  return helperPath;
}

test('node-pty permission repair makes prebuild and release helpers executable idempotently', () => {
  withNodePtyFixture((packageDir) => {
    const helpers = [
      writeHelper(path.join('prebuilds', 'darwin-arm64', 'spawn-helper'), packageDir),
      writeHelper(path.join('prebuilds', 'darwin-x64', 'spawn-helper'), packageDir),
      writeHelper(path.join('build', 'Release', 'spawn-helper'), packageDir),
    ];

    fixNodePtyPermissions(packageDir, 'darwin');

    for (const helperPath of helpers) {
      assert.equal(fs.statSync(helperPath).mode & 0o777, 0o755);
    }

    fixNodePtyPermissions(packageDir, 'darwin');

    for (const helperPath of helpers) {
      assert.equal(fs.statSync(helperPath).mode & 0o777, 0o755);
    }
  });
});

test('node-pty permission repair tolerates missing packages and helpers', () => {
  withNodePtyFixture((packageDir) => {
    assert.doesNotThrow(() => fixNodePtyPermissions(packageDir, 'darwin'));

    fs.mkdirSync(path.join(packageDir, 'prebuilds', 'darwin-arm64'), {
      recursive: true,
    });
    assert.doesNotThrow(() => fixNodePtyPermissions(packageDir, 'darwin'));
  });
});

test('node-pty permission repair is a no-op outside macOS', () => {
  withNodePtyFixture((packageDir) => {
    const helperPath = writeHelper(
      path.join('prebuilds', 'linux-x64', 'spawn-helper'),
      packageDir,
    );

    fixNodePtyPermissions(packageDir, 'linux');

    assert.equal(fs.statSync(helperPath).mode & 0o777, 0o644);
  });
});
