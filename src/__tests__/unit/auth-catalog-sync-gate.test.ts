import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthCatalogSyncGate } from '../../lib/auth-catalog-sync-gate';

const authenticated = {
  status: 'authenticated' as const,
  user: {
    id: 'user-1',
    username: 'alice',
    email: '',
    display_name: 'Alice',
    tenant_id: 'default',
    org_id: '',
    roles: [],
    permissions: [],
  },
};

test('a same-user token refresh does not invalidate an in-flight catalog sync', () => {
  const gate = new AuthCatalogSyncGate();
  const started = gate.apply(authenticated);

  assert.deepEqual(started, { kind: 'sync', userId: 'user-1', generation: 1 });
  assert.deepEqual(gate.apply(authenticated), { kind: 'ignore' });
  assert.equal(gate.complete('user-1', 1, true), true);
  assert.deepEqual(gate.apply(authenticated), { kind: 'ready' });
});
