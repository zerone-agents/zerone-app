import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { installTestDataDir } from './test-data-dir';

describe('installTestDataDir', () => {
  it('installs and cleans up an isolated data directory', () => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };

    const cleanup = installTestDataDir(env);
    const dataDir = env.YIONE_DATA_DIR;

    assert.ok(dataDir);
    assert.ok(dataDir.startsWith(os.tmpdir()));
    assert.ok(fs.existsSync(dataDir));

    cleanup();

    assert.equal(env.YIONE_DATA_DIR, undefined);
    assert.equal(fs.existsSync(dataDir), false);
  });

  it('preserves a caller-provided data directory', () => {
    const callerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-caller-'));
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', YIONE_DATA_DIR: callerDir };

    try {
      const cleanup = installTestDataDir(env);
      cleanup();

      assert.equal(env.YIONE_DATA_DIR, callerDir);
      assert.ok(fs.existsSync(callerDir));
    } finally {
      fs.rmSync(callerDir, { recursive: true, force: true });
    }
  });

  it('replaces a bootstrap directory inherited from another process', () => {
    const inheritedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yione-parent-'));
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      YIONE_DATA_DIR: inheritedDir,
      YIONE_TEST_DATA_DIR_OWNER_PID: String(process.pid + 1),
    };

    try {
      const cleanup = installTestDataDir(env);
      const childDir = env.YIONE_DATA_DIR;

      assert.ok(childDir);
      assert.notEqual(childDir, inheritedDir);
      assert.equal(env.YIONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));

      cleanup();

      assert.ok(fs.existsSync(inheritedDir));
    } finally {
      fs.rmSync(inheritedDir, { recursive: true, force: true });
    }
  });
});
