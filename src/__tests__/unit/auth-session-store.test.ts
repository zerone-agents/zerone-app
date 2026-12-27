import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AUTH_SESSION_KEY,
  AUTH_STORAGE_VERSION_KEY,
  createAuthSessionStore,
  createSafeStorageProtector,
  type AsyncSafeStorage,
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
    protect: async (value) => `protected:${value}`,
    unprotect: async (value) => value.startsWith('protected:') ? value.slice('protected:'.length) : null,
  });
  return { store, sessions };
}

function createFakeSafeStorage(overrides: Partial<AsyncSafeStorage> = {}): AsyncSafeStorage {
  return {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (plainText) => Buffer.from(`enc:${plainText}`, 'utf8'),
    decryptStringAsync: async (encrypted) => {
      const text = encrypted.toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('decrypt failed');
      return { result: text.slice('enc:'.length), shouldReEncrypt: false };
    },
    ...overrides,
  };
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

  it('round-trips one deployment-bound V2 envelope', async () => {
    const { store, sessions } = createHarness();
    assert.equal(await sessions.save({
      accessToken: 'access-one',
      refreshToken: 'refresh-one',
      expiresIn: 3600,
      userId: 'user-1',
    }), true);

    assert.deepEqual(await sessions.load(), {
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

  it('invalidates a V2 envelope from another deployment before decryption', async () => {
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
      protect: async (value) => value,
      unprotect: async () => {
        unprotectCalls += 1;
        return 'must-not-run';
      },
    });

    assert.equal(await isolated.load(), null);
    assert.equal(unprotectCalls, 0);
    assert.equal(store.get(AUTH_SESSION_KEY), undefined);
    sessions.clear();
  });

  it('reports expiration and atomically replaces a rotated pair', async () => {
    const { sessions } = createHarness();
    await sessions.save({ accessToken: 'old-access', refreshToken: 'old-refresh', expiresIn: -1 });
    assert.equal(await sessions.isAccessTokenExpired(), true);

    await sessions.save({ accessToken: 'new-access', refreshToken: 'new-refresh', expiresIn: 60 });
    assert.equal(await sessions.isAccessTokenExpired(), false);
    assert.deepEqual(await sessions.load(), {
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresAt: 1_060_000,
      userId: '',
    });
  });

  it('clears local credentials idempotently', async () => {
    const { store, sessions } = createHarness();
    await sessions.save({ accessToken: 'access', refreshToken: 'refresh', expiresIn: 60 });

    sessions.clear();
    sessions.clear();

    assert.equal(await sessions.load(), null);
    assert.equal(store.get(AUTH_STORAGE_VERSION_KEY), 2);
  });

  it('round-trips credentials through async safeStorage APIs', async () => {
    const store = new MemoryStore();
    const sessions = createAuthSessionStore({
      store,
      binding,
      now: () => 1_000_000,
      ...createSafeStorageProtector(createFakeSafeStorage()),
    });

    assert.equal(await sessions.save({
      accessToken: 'access-secret',
      refreshToken: 'refresh-secret',
      expiresIn: 60,
      userId: 'user-1',
    }), true);
    assert.deepEqual(store.get(AUTH_SESSION_KEY), {
      version: 2,
      deploymentId: binding.deploymentId,
      configFingerprint: binding.configFingerprint,
      protectedAccessToken: Buffer.from('enc:access-secret', 'utf8').toString('base64'),
      protectedRefreshToken: Buffer.from('enc:refresh-secret', 'utf8').toString('base64'),
      expiresAt: 1_060_000,
      userId: 'user-1',
    });
    assert.deepEqual(await sessions.load(), {
      accessToken: 'access-secret',
      refreshToken: 'refresh-secret',
      expiresAt: 1_060_000,
      userId: 'user-1',
    });
  });

  it('passes through values when async encryption is unavailable', async () => {
    const store = new MemoryStore();
    let encryptCalls = 0;
    let decryptCalls = 0;
    const sessions = createAuthSessionStore({
      store,
      binding,
      now: () => 1_000_000,
      ...createSafeStorageProtector(createFakeSafeStorage({
        isAsyncEncryptionAvailable: async () => false,
        encryptStringAsync: async () => {
          encryptCalls += 1;
          throw new Error('should not be called');
        },
        decryptStringAsync: async () => {
          decryptCalls += 1;
          throw new Error('should not be called');
        },
      })),
    });

    assert.equal(await sessions.save({
      accessToken: 'plain-access',
      refreshToken: 'plain-refresh',
      expiresIn: 60,
    }), true);
    assert.deepEqual(await sessions.load(), {
      accessToken: 'plain-access',
      refreshToken: 'plain-refresh',
      expiresAt: 1_060_000,
      userId: '',
    });
    assert.equal(encryptCalls, 0);
    assert.equal(decryptCalls, 0);
  });

  it('fails closed without writing when async encryption fails', async () => {
    const store = new MemoryStore();
    const sessions = createAuthSessionStore({
      store,
      binding,
      now: () => 1_000_000,
      ...createSafeStorageProtector(createFakeSafeStorage({
        encryptStringAsync: async () => { throw new Error('keychain locked'); },
      })),
    });

    assert.equal(await sessions.save({
      accessToken: 'access-secret',
      refreshToken: 'refresh-secret',
      expiresIn: 60,
    }), false);
    assert.equal(store.get(AUTH_SESSION_KEY), undefined);
  });

  it('clears the stored envelope when async decryption fails', async () => {
    const store = new MemoryStore();
    const sessions = createAuthSessionStore({
      store,
      binding,
      now: () => 1_000_000,
      ...createSafeStorageProtector(createFakeSafeStorage({
        decryptStringAsync: async () => { throw new Error('corrupt ciphertext'); },
      })),
    });

    assert.equal(await sessions.save({
      accessToken: 'access-secret',
      refreshToken: 'refresh-secret',
      expiresIn: 60,
    }), true);
    assert.equal(await sessions.load(), null);
    assert.equal(store.get(AUTH_SESSION_KEY), undefined);
  });

  it('aborts a stale save when clear runs while protect is in flight', async () => {
    const store = new MemoryStore();
    let releaseProtect!: (value: string | null) => void;
    const protectPromise = new Promise<string | null>((resolve) => {
      releaseProtect = resolve;
    });
    const sessions = createAuthSessionStore({
      store,
      binding,
      now: () => 1_000_000,
      protect: () => protectPromise,
      unprotect: async (value) => value.startsWith('protected:') ? value.slice('protected:'.length) : null,
    });

    const savePromise = sessions.save({
      accessToken: 'stale-access',
      refreshToken: 'stale-refresh',
      expiresIn: 60,
    });
    sessions.clear();
    releaseProtect('protected:stale');

    assert.equal(await savePromise, false);
    assert.equal(store.get(AUTH_SESSION_KEY), undefined);
    assert.equal(await sessions.load(), null);
  });

  it('does not let a stale load failure delete a newer saved session', async () => {
    const store = new MemoryStore();
    let rejectOldUnprotect!: (error: Error) => void;
    let firstUnprotect = true;
    const sessions = createAuthSessionStore({
      store,
      binding,
      now: () => 1_000_000,
      protect: async (value) => `protected:${value}`,
      unprotect: (value) => {
        if (firstUnprotect) {
          firstUnprotect = false;
          return new Promise<string | null>((_resolve, reject) => {
            rejectOldUnprotect = reject;
          });
        }
        return Promise.resolve(value.startsWith('protected:') ? value.slice('protected:'.length) : null);
      },
    });

    assert.equal(await sessions.save({
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
      expiresIn: 60,
      userId: 'old-user',
    }), true);
    const oldLoadPromise = sessions.load();

    assert.equal(await sessions.save({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresIn: 60,
      userId: 'new-user',
    }), true);
    rejectOldUnprotect(new Error('old decrypt failed'));

    assert.equal(await oldLoadPromise, null);
    assert.deepEqual(await sessions.load(), {
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      expiresAt: 1_060_000,
      userId: 'new-user',
    });
  });

  it('returns null when clear runs while load is in flight', async () => {
    const store = new MemoryStore();
    let resolveUnprotect!: (value: string | null) => void;
    const sessions = createAuthSessionStore({
      store,
      binding,
      now: () => 1_000_000,
      protect: async (value) => `protected:${value}`,
      unprotect: () => new Promise<string | null>((resolve) => {
        resolveUnprotect = resolve;
      }),
    });

    assert.equal(await sessions.save({
      accessToken: 'access-one',
      refreshToken: 'refresh-one',
      expiresIn: 60,
      userId: 'user-1',
    }), true);
    const loadPromise = sessions.load();

    sessions.clear();
    resolveUnprotect('access-one');

    assert.equal(await loadPromise, null);
    assert.equal(store.get(AUTH_SESSION_KEY), undefined);
  });
});
