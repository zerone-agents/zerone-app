import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureSyncConfig } from '../../../electron/cloud-sync-context';
import type { AuthState, UserInfo } from '../../types';

const user: UserInfo = { id: 'u', tenant_id: 't', username: '', display_name: '', email: '', org_id: '', roles: [], permissions: [] };
test('token refresh cannot attach old credentials to a newly authenticated account', async () => {
  let state: AuthState = { status: 'authenticated', user }; let resolved = false;
  const result = await captureSyncConfig({ getState: () => state, apiUrl: 'https://hub.example',
    getToken: async () => { state = { status: 'authenticated', user: { ...user, id: 'other' } }; return 'old-token'; },
    resolve: () => { resolved = true; return null; } });
  assert.equal(result, null); assert.equal(resolved, false);
});
test('same-account refreshed credentials are captured only after the refresh finishes', async () => {
  const config = await captureSyncConfig({ getState: () => ({ status: 'authenticated', user }), apiUrl: 'https://hub.example', getToken: async () => 'new-token',
    resolve: (token, origin, current) => ({ target: { origin, serverIdentity: origin, userId: current.id, tenantId: current.tenant_id }, credentials: { token } }) });
  assert.equal(config?.credentials.token, 'new-token'); assert.equal(config?.target.userId, 'u');
});
