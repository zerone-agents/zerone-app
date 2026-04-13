import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DependencyManager } from '../../lib/dependency-manager';

describe('DependencyManager', () => {
  const manager = new DependencyManager();

  describe('getInstallers', () => {
    it('returns all installers in correct order', () => {
      const installers = manager.getInstallers();
      assert.equal(installers.length, 1);
      assert.equal(installers[0].name, 'git');
    });
  });

  describe('checkAll', () => {
    it('returns status for all dependencies', async () => {
      const statuses = await manager.checkAll();
      assert.equal(statuses.length, 1);
      for (const status of statuses) {
        assert.ok(typeof status.installed === 'boolean');
      }
    });
  });
});