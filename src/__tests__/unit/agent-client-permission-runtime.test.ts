import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolvePermissionRuntimeConfig } from '../../lib/agent-client/resolve-config';

describe('agent permission runtime configuration', () => {
  it('keeps the permission handler enabled when the caller does not request a system bypass', () => {
    assert.deepEqual(resolvePermissionRuntimeConfig(false, false, 'acceptEdits'), {
      skipPermissions: false,
      permissionMode: 'acceptEdits',
    });
  });

  it('only bypasses the handler for the global dangerous skip setting', () => {
    assert.deepEqual(resolvePermissionRuntimeConfig(true, false, 'acceptEdits'), {
      skipPermissions: true,
      permissionMode: 'bypassPermissions',
    });
  });
});
