import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NodeInstaller } from '../../lib/installers/node-installer';

describe('NodeInstaller', () => {
  const installer = new NodeInstaller();

  describe('checkInstalled', () => {
    it('returns installed status with version when node exists', async () => {
      const status = await installer.checkInstalled();
      assert.ok(typeof status.installed === 'boolean');
      if (status.installed) {
        assert.ok(status.version, 'Version should be present when installed');
      }
    });
  });

  describe('name and displayName', () => {
    it('has correct name', () => {
      assert.equal(installer.name, 'node');
    });
    it('has correct displayName', () => {
      assert.equal(installer.displayName, 'Node.js');
    });
  });
});