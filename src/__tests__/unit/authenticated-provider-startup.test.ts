import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { initializeAuthenticatedProviderCatalog } from '../../lib/authenticated-provider-startup';
import type { UserInfo } from '../../types';

const user: UserInfo = {
  id: 'user-1',
  username: 'zero',
  email: 'zero@example.test',
  display_name: 'Zero',
  tenant_id: 'tenant-1',
  org_id: 'org-1',
  roles: [],
  permissions: [],
};

describe('initializeAuthenticatedProviderCatalog', () => {
  it('syncs the remote provider keys before authenticated startup completes', async () => {
    const calls: string[] = [];
    const result = await initializeAuthenticatedProviderCatalog({
      getUserInfo: async () => {
        calls.push('user');
        return user;
      },
      syncProviderCatalog: async () => {
        calls.push('providers');
        return true;
      },
    });

    assert.deepEqual(calls, ['user', 'providers']);
    assert.deepEqual(result, { user, providerCatalogSynced: true });
  });

  it('does not request provider keys without an authenticated user', async () => {
    let syncCalls = 0;
    const result = await initializeAuthenticatedProviderCatalog({
      getUserInfo: async () => null,
      syncProviderCatalog: async () => {
        syncCalls += 1;
        return true;
      },
    });

    assert.equal(syncCalls, 0);
    assert.deepEqual(result, { user: null, providerCatalogSynced: false });
  });
});
