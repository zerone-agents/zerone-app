import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GitInstaller } from '../../lib/installers/git-installer';

describe('GitInstaller', () => {
  const installer = new GitInstaller();

  describe('checkInstalled', () => {
    it('returns installed status with version when git exists', async () => {
      const status = await installer.checkInstalled();
      assert.ok(typeof status.installed === 'boolean');
      if (status.installed) {
        assert.ok(status.version, 'Version should be present when installed');
      }
    });
  });

  describe('name and displayName', () => {
    it('has correct name', () => {
      assert.equal(installer.name, 'git');
    });
    it('has correct displayName', () => {
      assert.equal(installer.displayName, 'Git');
    });
  });
});