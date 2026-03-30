import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeInstaller } from '../../lib/installers/claude-installer';

describe('ClaudeInstaller', () => {
  const installer = new ClaudeInstaller();

  describe('checkInstalled', () => {
    it('returns installed status', async () => {
      const status = await installer.checkInstalled();
      assert.ok(typeof status.installed === 'boolean');
    });
  });

  describe('name and displayName', () => {
    it('has correct name', () => {
      assert.equal(installer.name, 'claude');
    });
    it('has correct displayName', () => {
      assert.equal(installer.displayName, 'Claude CLI');
    });
  });
});