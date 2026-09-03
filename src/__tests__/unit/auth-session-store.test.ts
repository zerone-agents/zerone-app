import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AUTH_SESSION_KEY,
  AUTH_STORAGE_VERSION_KEY,
  createAuthSessionStore,
  type AuthSessionKeyValueStore,
} from '../../../electron/auth-session-store';

class MemoryStore implements AuthSessionKeyValueStore {
  readonly values = new Map<string, unknown>();
  readonly deleted: string[] = [];

  get(key: string): unknown {
    return this.values.get(key);
  }

  set(key: string, value: unknown): void {
    this.values.set(key, value);
  }

  delete(key: string): void {
    this.deleted.push(key);
    this.values.delete(key);
  }
}

const binding = {
  deploymentId: 'acme-private',
  configFingerprint: 'a'.repeat(64),
};

function createHarness(now = 1_000_000) {
  const store = new MemoryStore();
  const sessions = createAuthSessionStore({
    store,
    binding,
    now: () => now,
    protect: (value) => `protected:${value}`,
    unprotect: (value) => value.startsWith('protected:') ? value.slice('protected:'.length) : null,
  });
  return { store, sessions };
}

describe('auth session store', () => {
  it('deletes every legacy key once without reading or decrypting it', () => {
    const { store, sessions } = createHarness();
    for (const key of ['auth.access_token', 'auth.refresh_token', 'auth.expires_at', 'auth.user_id']) {
      store.values.set(key, 'legacy-secret');
    }

    sessions.initialize();
    sessions.initialize();

    assert.equal(store.get(AUTH_STORAGE_VERSION_KEY), 2);
    assert.deepEqual(store.deleted, [
      'auth.access_token',
      'auth.refresh_token',
      'auth.expires_at',
      'auth.user_id',
      AUTH_SESSION_KEY,
    ]);
  });

  it('round-trips one deployment-bound V2 envelope', () => {
    const { store, sessions } = createHarness();
    sessions.save({
      accessToken: 'access-one',
      refreshToken: 'refresh-one',
      expiresIn: 3600,
      userId: 'user-1',
    });

    assert.deepEqual(sessions.load(), {
      accessToken: 'access-one',
      refreshToken: 'refresh-one',
      expiresAt: 4_600_000,
      userId: 'user-1',
    });
    assert.deepEqual(store.get(AUTH_SESSION_KEY), {
      version: 2,
      deploymentId: binding.deploymentId,
      configFingerprint: binding.configFingerprint,
      protectedAccessToken: 'protected:access-one',
      protectedRefreshToken: 'protected:refresh-one',
      expiresAt: 4_600_000,
      userId: 'user-1',
    });
  });

  it('invalidates a V2 envelope from another deployment before decryption', () => {
    const { store, sessions } = createHarness();
    let unprotectCalls = 0;
    store.set(AUTH_STORAGE_VERSION_KEY, 2);
    store.set(AUTH_SESSION_KEY, {
      version: 2,
      deploymentId: 'other',
      configFingerprint: 'b'.repeat(64),
      protectedAccessToken: 'protected:access',
      protectedRefreshToken: 'protected:refresh',
      expiresAt: 2_000_000,
      userId: 'user-1',
    });
    const isolated = createAuthSessionStore({
      store,
      binding,
      now: () => 1_000_000,
      protect: (value) => value,
      unprotect: () => {
        unprotectCalls += 1;
        return 'must-not-run';
      },
    });

    assert.equal(isolated.load(), null);
    assert.equal(unprotectCalls, 0);
    assert.equal(store.get(AUTH_SESSION_KEY), undefined);
    sessions.clear();
  });

  it('reports expiration and atomically replaces a rotated pair', () => {
    const { sessions } = createHarness();
    sessions.save({ accessToken: 'old-access', refreshToken: 'old-refresh', expiresIn: -1 });
    assert.equal(sessions.isAccessTokenExpired(), true);

    sessions.save({ accessToken: 'new-access', refreshToken: 'new-refresh', expiresIn: 60 });
    assert.equal(sessions.isAccessTokenExpired(), false);
    assert.deepEqual(sessions.load(), {
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresAt: 1_060_000,
      userId: '',
    });
  });

  it('clears local credentials idempotently', () => {
    const { store, sessions } = createHarness();
    sessions.save({ accessToken: 'access', refreshToken: 'refresh', expiresIn: 60 });

    sessions.clear();
    sessions.clear();

    assert.equal(sessions.load(), null);
    assert.equal(store.get(AUTH_STORAGE_VERSION_KEY), 2);
  });
});
