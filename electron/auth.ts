/**
 * Authentication module for OAuth 2.0 + Casdoor integration.
 * Handles token storage, validation, and refresh using Electron safeStorage.
 */

import { safeStorage } from 'electron';
import net from 'node:net';
import { getAuthConfig, getBackendUrl } from './config';
import { normalizeAuthTokenResponse } from './auth-token-response';
import type { UserInfo } from '../src/types';

export type { UserInfo } from '../src/types';

const STORE_KEY_ACCESS_TOKEN = 'auth.access_token';
const STORE_KEY_REFRESH_TOKEN = 'auth.refresh_token';
const STORE_KEY_TOKEN_EXPIRES_AT = 'auth.expires_at';
const STORE_KEY_USER_ID = 'auth.user_id';

interface TokenData {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  userId: string;
  userInfo?: UserInfo;
}

interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

let memoryCache: TokenData | null = null;
let electronStore: {
  get: (key: string) => string | undefined;
  set: (key: string, value: string) => void;
  delete: (key: string) => void;
  path?: string;
} | null = null;

async function getStore() {
  if (!electronStore) {
    const { default: Store } = await import('electron-store');
    electronStore = new Store({ name: 'auth' }) as unknown as typeof electronStore;
  }
  return electronStore!;
}

function encrypt(value: string): string | null {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(value);
      return encrypted.toString('base64');
    }
    return value;
  } catch (err) {
    console.error('[auth] Encryption failed:', err);
    return null;
  }
}

function decrypt(value: string): string | null {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      const buffer = Buffer.from(value, 'base64');
      return safeStorage.decryptString(buffer);
    }
    return value;
  } catch (err) {
    console.error('[auth] Decryption failed:', err);
    return null;
  }
}

export async function saveTokens(authResponse: unknown): Promise<boolean> {
  const normalized = normalizeAuthTokenResponse(authResponse);
  if (!normalized) {
    console.error('[auth] Cannot save auth response without valid access and refresh tokens');
    return false;
  }
  const config = getAuthConfig();
  const expiresAt = Date.now() + (normalized.expiresIn || config.tokenExpiresIn) * 1000;

  const accessToken = encrypt(normalized.accessToken);
  const refreshToken = encrypt(normalized.refreshToken);

  if (!accessToken || !refreshToken) {
    console.error('[auth] Failed to encrypt tokens');
    return false;
  }

  const store = await getStore();
  const userId = normalized.user?.id || memoryCache?.userId || store.get(STORE_KEY_USER_ID) || '';
  const userInfo = normalized.user ?? memoryCache?.userInfo;

  store.set(STORE_KEY_ACCESS_TOKEN, accessToken);
  store.set(STORE_KEY_REFRESH_TOKEN, refreshToken);
  store.set(STORE_KEY_TOKEN_EXPIRES_AT, String(expiresAt));
  if (userId) {
    store.set(STORE_KEY_USER_ID, userId);
  }

  memoryCache = {
    accessToken: normalized.accessToken,
    refreshToken: normalized.refreshToken,
    expiresAt,
    userId,
    userInfo,
  };

  console.log('[auth] Tokens saved, expires at:', new Date(expiresAt).toISOString());
  return true;
}

export async function loadTokens(): Promise<StoredTokens | null> {
  if (memoryCache) {
    return {
      accessToken: memoryCache.accessToken,
      refreshToken: memoryCache.refreshToken,
      expiresAt: memoryCache.expiresAt,
    };
  }

  const store = await getStore();
  const encryptedAccessToken = store.get(STORE_KEY_ACCESS_TOKEN);
  const encryptedRefreshToken = store.get(STORE_KEY_REFRESH_TOKEN);
  const expiresAtStr = store.get(STORE_KEY_TOKEN_EXPIRES_AT);

  if (!encryptedAccessToken || !encryptedRefreshToken || !expiresAtStr) {
    return null;
  }

  const accessToken = decrypt(encryptedAccessToken);
  const refreshToken = decrypt(encryptedRefreshToken);

  if (!accessToken || !refreshToken) {
    console.error('[auth] Failed to decrypt tokens');
    return null;
  }

  const expiresAt = parseInt(expiresAtStr, 10);
  
  memoryCache = {
    accessToken,
    refreshToken,
    expiresAt,
    userId: store.get(STORE_KEY_USER_ID) || '',
  };

  return { accessToken, refreshToken, expiresAt };
}

export async function clearTokens(): Promise<void> {
  const store = await getStore();
  store.delete(STORE_KEY_ACCESS_TOKEN);
  store.delete(STORE_KEY_REFRESH_TOKEN);
  store.delete(STORE_KEY_TOKEN_EXPIRES_AT);
  store.delete(STORE_KEY_USER_ID);
  memoryCache = null;
  console.log('[auth] Tokens cleared');
}

export async function getAccessToken(): Promise<string | null> {
  const tokens = await loadTokens();
  return tokens?.accessToken || null;
}

export async function getRefreshToken(): Promise<string | null> {
  const tokens = await loadTokens();
  return tokens?.refreshToken || null;
}

export async function isTokenExpired(): Promise<boolean> {
  const tokens = await loadTokens();
  if (!tokens) return true;
  return Date.now() >= tokens.expiresAt;
}

export async function shouldRefreshToken(): Promise<boolean> {
  const tokens = await loadTokens();
  if (!tokens) return false;
  const config = getAuthConfig();
  return Date.now() >= tokens.expiresAt - config.refreshThresholdMs;
}

export async function validateToken(): Promise<{ valid: boolean; user?: UserInfo }> {
  const tokens = await loadTokens();
  if (!tokens) {
    return { valid: false };
  }

  if (Date.now() >= tokens.expiresAt) {
    return { valid: false };
  }

  try {
    const response = await fetch(`${getBackendUrl()}/auth/userinfo`, {
      headers: {
        'Authorization': `Bearer ${tokens.accessToken}`,
      },
    });

    if (!response.ok) {
      return { valid: false };
    }

    const body = await response.json();
    if (!body.success || !body.data) {
      return { valid: false };
    }
    const d = body.data;
    const user: UserInfo = {
      id: d.user_id || d.id || '',
      username: d.username || d.name || d.email || '',
      email: d.email || '',
      display_name: d.display_name || d.name || d.username || '',
      tenant_id: d.tenant_id || '',
      org_id: d.org_id || '',
      avatar: d.avatar || undefined,
      roles: d.roles || [],
      permissions: d.permissions || [],
    };
    if (memoryCache) {
      memoryCache.userInfo = user;
    }
    return { valid: true, user };
  } catch (err) {
    console.error('[auth] Token validation failed:', err);
    return { valid: false };
  }
}

let refreshPromise: Promise<{ success: boolean; user?: UserInfo }> | null = null;

async function performAccessTokenRefresh(): Promise<{ success: boolean; user?: UserInfo }> {
  const tokens = await loadTokens();
  if (!tokens) {
    return { success: false };
  }

  try {
    const response = await fetch(`${getBackendUrl()}/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        refresh_token: tokens.refreshToken,
      }),
    });

    if (!response.ok) {
      console.error('[auth] Token refresh failed:', response.status);
      clearTokens();
      return { success: false };
    }

    const authResponse = await response.json() as { success?: boolean; data?: unknown };

    if (!authResponse.success || !authResponse.data) {
      console.error('[auth] Token refresh returned unsuccessful response');
      clearTokens();
      return { success: false };
    }

    if (!(await saveTokens(authResponse.data))) {
      return { success: false };
    }
    return { success: true, user: getUserInfo() ?? undefined };
  } catch (err) {
    console.error('[auth] Token refresh error:', err);
    return { success: false };
  }
}

export function refreshAccessToken(): Promise<{ success: boolean; user?: UserInfo }> {
  if (!refreshPromise) {
    refreshPromise = performAccessTokenRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

export async function logout(): Promise<void> {
  const tokens = await loadTokens();
  
  if (tokens?.refreshToken) {
    try {
      await fetch(`${getBackendUrl()}/auth/logout`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${tokens.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          refresh_token: tokens.refreshToken,
        }),
      });
    } catch (err) {
      console.error('[auth] Logout request failed:', err);
    }
  }

  clearTokens();
}

export async function checkNetworkConnectivity(): Promise<boolean> {
  const config = getAuthConfig();
  try {
    const url = new URL(getBackendUrl());
    const host = url.hostname;
    const port = parseInt(url.port, 10) || (url.protocol === 'https:' ? 443 : 80);

    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection({ host, port }, () => {
        socket.destroy();
        resolve();
      });
      socket.on('error', reject);
      setTimeout(() => {
        socket.destroy();
        reject(new Error('Connect timed out'));
      }, config.networkTimeoutMs);
    });

    return true;
  } catch (err) {
    console.error('[auth] Network check failed:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

export async function getCurrentUserId(): Promise<string | null> {
  const tokens = await loadTokens();
  if (!tokens) return null;
  return memoryCache?.userId || (await getStore()).get(STORE_KEY_USER_ID) as string | null;
}

export function setCachedUserInfo(user: UserInfo): void {
  if (memoryCache) {
    memoryCache.userInfo = user;
  } else {
    memoryCache = {
      accessToken: '',
      refreshToken: '',
      expiresAt: 0,
      userId: user.id,
      userInfo: user,
    };
  }
}

export function getUserInfo(): UserInfo | null {
  return memoryCache?.userInfo ?? null;
}
