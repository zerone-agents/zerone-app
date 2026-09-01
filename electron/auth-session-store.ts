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

interface AuthSessionStoreDependencies {
  store: AuthSessionKeyValueStore;
  binding: AuthSessionBinding;
  now?: () => number;
  protect: (value: string) => string | null;
  unprotect: (value: string) => string | null;
}

export interface AuthSessionStore {
  initialize(): void;
  save(input: SaveAuthSessionInput): boolean;
  load(): AuthSessionTokens | null;
  clear(): void;
  isAccessTokenExpired(thresholdMs?: number): boolean;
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
    dependencies.store.delete(AUTH_SESSION_KEY);
  }

  function save(input: SaveAuthSessionInput): boolean {
    initialize();
    if (!input.accessToken || !input.refreshToken || !Number.isFinite(input.expiresIn)) {
      return false;
    }
    const protectedAccessToken = dependencies.protect(input.accessToken);
    const protectedRefreshToken = dependencies.protect(input.refreshToken);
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

  function load(): AuthSessionTokens | null {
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

    try {
      const accessToken = dependencies.unprotect(value.protectedAccessToken);
      const refreshToken = dependencies.unprotect(value.protectedRefreshToken);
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
      clear();
      return null;
    }
  }

  function isAccessTokenExpired(thresholdMs = 0): boolean {
    const session = load();
    return !session || now() >= session.expiresAt - thresholdMs;
  }

  return { initialize, save, load, clear, isAccessTokenExpired };
}
