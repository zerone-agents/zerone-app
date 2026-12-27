export const AUTH_SESSION_KEY = 'auth.session.v2';
export const AUTH_STORAGE_VERSION_KEY = 'auth.storage_version';

const AUTH_STORAGE_VERSION = 2;
const LEGACY_KEYS = [
  'auth.access_token',
  'auth.refresh_token',
  'auth.expires_at',
  'auth.user_id',
] as const;

export interface AuthSessionKeyValueStore {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
}

export interface AuthSessionBinding {
  deploymentId: string;
  configFingerprint: string;
}

export interface AuthSessionTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  userId: string;
}

export interface SaveAuthSessionInput {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  userId?: string;
}

interface StoredAuthSessionEnvelope {
  version: 2;
  deploymentId: string;
  configFingerprint: string;
  protectedAccessToken: string;
  protectedRefreshToken: string;
  expiresAt: number;
  userId: string;
}

export interface AsyncSafeStorage {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

interface AuthSessionStoreDependencies {
  store: AuthSessionKeyValueStore;
  binding: AuthSessionBinding;
  now?: () => number;
  protect: (value: string) => Promise<string | null>;
  unprotect: (value: string) => Promise<string | null>;
}

export interface AuthSessionStore {
  initialize(): void;
  save(input: SaveAuthSessionInput): Promise<boolean>;
  load(): Promise<AuthSessionTokens | null>;
  clear(): void;
  isAccessTokenExpired(thresholdMs?: number): Promise<boolean>;
}

export function createSafeStorageProtector(
  safeStorage: AsyncSafeStorage,
): Pick<AuthSessionStoreDependencies, 'protect' | 'unprotect'> {
  return {
    async protect(value: string): Promise<string | null> {
      try {
        if (!(await safeStorage.isAsyncEncryptionAvailable())) return value;
        return (await safeStorage.encryptStringAsync(value)).toString('base64');
      } catch {
        console.error('[auth] Failed to protect session credentials');
        return null;
      }
    },
    async unprotect(value: string): Promise<string | null> {
      try {
        if (!(await safeStorage.isAsyncEncryptionAvailable())) return value;
        const { result } = await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'));
        return result;
      } catch {
        console.error('[auth] Failed to unprotect session credentials');
        return null;
      }
    },
  };
}

function isStoredEnvelope(value: unknown): value is StoredAuthSessionEnvelope {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const envelope = value as Partial<StoredAuthSessionEnvelope>;
  return envelope.version === 2
    && typeof envelope.deploymentId === 'string'
    && typeof envelope.configFingerprint === 'string'
    && typeof envelope.protectedAccessToken === 'string'
    && envelope.protectedAccessToken.length > 0
    && typeof envelope.protectedRefreshToken === 'string'
    && envelope.protectedRefreshToken.length > 0
    && typeof envelope.expiresAt === 'number'
    && Number.isFinite(envelope.expiresAt)
    && typeof envelope.userId === 'string';
}

export function createAuthSessionStore(
  dependencies: AuthSessionStoreDependencies,
): AuthSessionStore {
  const now = dependencies.now ?? Date.now;
  let initialized = false;
  let generation = 0;

  function initialize(): void {
    if (initialized) return;
    initialized = true;
    if (dependencies.store.get(AUTH_STORAGE_VERSION_KEY) === AUTH_STORAGE_VERSION) return;

    for (const key of LEGACY_KEYS) {
      dependencies.store.delete(key);
    }
    dependencies.store.delete(AUTH_SESSION_KEY);
    dependencies.store.set(AUTH_STORAGE_VERSION_KEY, AUTH_STORAGE_VERSION);
  }

  function clear(): void {
    initialize();
    generation += 1;
    dependencies.store.delete(AUTH_SESSION_KEY);
  }

  async function save(input: SaveAuthSessionInput): Promise<boolean> {
    initialize();
    if (!input.accessToken || !input.refreshToken || !Number.isFinite(input.expiresIn)) {
      return false;
    }
    const saveGeneration = ++generation;
    const protectedAccessToken = await dependencies.protect(input.accessToken);
    if (saveGeneration !== generation) return false;
    const protectedRefreshToken = await dependencies.protect(input.refreshToken);
    if (saveGeneration !== generation) return false;
    if (!protectedAccessToken || !protectedRefreshToken) return false;

    const envelope: StoredAuthSessionEnvelope = {
      version: 2,
      deploymentId: dependencies.binding.deploymentId,
      configFingerprint: dependencies.binding.configFingerprint,
      protectedAccessToken,
      protectedRefreshToken,
      expiresAt: now() + input.expiresIn * 1000,
      userId: input.userId ?? '',
    };
    dependencies.store.set(AUTH_SESSION_KEY, envelope);
    return true;
  }

  async function load(): Promise<AuthSessionTokens | null> {
    initialize();
    const value = dependencies.store.get(AUTH_SESSION_KEY);
    if (!isStoredEnvelope(value)) {
      if (value !== undefined) clear();
      return null;
    }
    if (
      value.deploymentId !== dependencies.binding.deploymentId
      || value.configFingerprint !== dependencies.binding.configFingerprint
    ) {
      clear();
      return null;
    }

    const loadGeneration = generation;
    try {
      const accessToken = await dependencies.unprotect(value.protectedAccessToken);
      if (loadGeneration !== generation) return null;
      const refreshToken = await dependencies.unprotect(value.protectedRefreshToken);
      if (loadGeneration !== generation) return null;
      if (!accessToken || !refreshToken) {
        clear();
        return null;
      }
      return {
        accessToken,
        refreshToken,
        expiresAt: value.expiresAt,
        userId: value.userId,
      };
    } catch {
      if (loadGeneration === generation) clear();
      return null;
    }
  }

  async function isAccessTokenExpired(thresholdMs = 0): Promise<boolean> {
    const session = await load();
    return !session || now() >= session.expiresAt - thresholdMs;
  }

  return { initialize, save, load, clear, isAccessTokenExpired };
}
