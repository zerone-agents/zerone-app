import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { installTestDataDir } from './test-data-dir';

describe('installTestDataDir', () => {
  it('installs and cleans up an isolated data directory', () => {
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', USERPROFILE: 'original-profile' };

    const cleanup = installTestDataDir(env);
    const dataDir = env.ZERONE_DATA_DIR;
    const homeDir = env.HOME;

    assert.ok(dataDir);
    assert.ok(dataDir.startsWith(os.tmpdir()));
    assert.ok(fs.existsSync(dataDir));
    assert.ok(homeDir);
    assert.equal(env.USERPROFILE, homeDir);
    assert.ok(homeDir.startsWith(os.tmpdir()));
    assert.ok(fs.existsSync(homeDir));

    cleanup();

    assert.equal(env.ZERONE_DATA_DIR, undefined);
    assert.equal(fs.existsSync(dataDir), false);
    assert.equal(env.HOME, undefined);
    assert.equal(env.USERPROFILE, 'original-profile');
    assert.equal(fs.existsSync(homeDir), false);
  });

  it('preserves a caller-provided data directory', () => {
    const callerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-caller-'));
    const env: NodeJS.ProcessEnv = { NODE_ENV: 'test', ZERONE_DATA_DIR: callerDir };

    try {
      const cleanup = installTestDataDir(env);
      cleanup();

      assert.equal(env.ZERONE_DATA_DIR, callerDir);
      assert.ok(fs.existsSync(callerDir));
    } finally {
      fs.rmSync(callerDir, { recursive: true, force: true });
    }
  });

  it('replaces a bootstrap directory inherited from another process', () => {
    const inheritedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-parent-'));
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      ZERONE_DATA_DIR: inheritedDir,
      ZERONE_TEST_DATA_DIR_OWNER_PID: String(process.pid + 1),
    };

    try {
      const cleanup = installTestDataDir(env);
      const childDir = env.ZERONE_DATA_DIR;

      assert.ok(childDir);
      assert.notEqual(childDir, inheritedDir);
      assert.equal(env.ZERONE_TEST_DATA_DIR_OWNER_PID, String(process.pid));

      cleanup();

      assert.ok(fs.existsSync(inheritedDir));
    } finally {
      fs.rmSync(inheritedDir, { recursive: true, force: true });
    }
  });
});
