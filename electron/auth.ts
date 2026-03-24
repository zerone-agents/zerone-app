/**
 * Authentication module for OAuth 2.0 + Casdoor integration.
 * Handles token storage, validation, and refresh using Electron safeStorage.
 */

import { safeStorage } from 'electron';
import { getAuthConfig, getBackendUrl } from './config';
import type { UserInfo, AuthResponse } from '../src/types';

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

function getStore() {
  if (!electronStore) {
    const Store = require('electron-store').default;
    electronStore = new Store({ name: 'auth' });
  }
  const store = electronStore!;
  console.log('[auth] electron-store path:', store.path);
  console.log('[auth] safeStorage available:', safeStorage.isEncryptionAvailable());
  return store;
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

export function saveTokens(authResponse: AuthResponse['data']): void {
  if (!authResponse) {
    console.error('[auth] Cannot save null auth response');
    return;
  }
  const config = getAuthConfig();
  const expiresAt = Date.now() + (authResponse.expires_in || config.tokenExpiresIn) * 1000;

  const accessToken = encrypt(authResponse.access_token);
  const refreshToken = encrypt(authResponse.refresh_token);

  if (!accessToken || !refreshToken) {
    console.error('[auth] Failed to encrypt tokens');
    return;
  }

  const store = getStore();
  console.log('[auth] saveTokens: writing to store...');
  store.set(STORE_KEY_ACCESS_TOKEN, accessToken);
  store.set(STORE_KEY_REFRESH_TOKEN, refreshToken);
  store.set(STORE_KEY_TOKEN_EXPIRES_AT, String(expiresAt));
  store.set(STORE_KEY_USER_ID, authResponse.user.id);
  console.log('[auth] saveTokens: store set complete, verifying...');
  console.log('[auth] saveTokens: accessToken in store:', !!store.get(STORE_KEY_ACCESS_TOKEN));
  console.log('[auth] saveTokens: store path:', (store as any).path);

  memoryCache = {
    accessToken: authResponse.access_token,
    refreshToken: authResponse.refresh_token,
    expiresAt,
    userId: authResponse.user.id,
  };

  console.log('[auth] Tokens saved, expires at:', new Date(expiresAt).toISOString());
}

export function loadTokens(): StoredTokens | null {
  if (memoryCache) {
    console.log('[auth] loadTokens: returning from memoryCache');
    return {
      accessToken: memoryCache.accessToken,
      refreshToken: memoryCache.refreshToken,
      expiresAt: memoryCache.expiresAt,
    };
  }

  const store = getStore();
  const encryptedAccessToken = store.get(STORE_KEY_ACCESS_TOKEN);
  const encryptedRefreshToken = store.get(STORE_KEY_REFRESH_TOKEN);
  const expiresAtStr = store.get(STORE_KEY_TOKEN_EXPIRES_AT);

  console.log('[auth] loadTokens: store keys found:', {
    hasAccessToken: !!encryptedAccessToken,
    hasRefreshToken: !!encryptedRefreshToken,
    hasExpiresAt: !!expiresAtStr,
  });

  if (!encryptedAccessToken || !encryptedRefreshToken || !expiresAtStr) {
    console.log('[auth] loadTokens: missing required keys in store');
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

export function clearTokens(): void {
  const store = getStore();
  store.delete(STORE_KEY_ACCESS_TOKEN);
  store.delete(STORE_KEY_REFRESH_TOKEN);
  store.delete(STORE_KEY_TOKEN_EXPIRES_AT);
  store.delete(STORE_KEY_USER_ID);
  memoryCache = null;
  console.log('[auth] Tokens cleared');
}

export function getAccessToken(): string | null {
  const tokens = loadTokens();
  return tokens?.accessToken || null;
}

export function getRefreshToken(): string | null {
  const tokens = loadTokens();
  return tokens?.refreshToken || null;
}

export function isTokenExpired(): boolean {
  const tokens = loadTokens();
  if (!tokens) return true;
  return Date.now() >= tokens.expiresAt;
}

export function shouldRefreshToken(): boolean {
  const tokens = loadTokens();
  if (!tokens) return false;
  const config = getAuthConfig();
  return Date.now() >= tokens.expiresAt - config.refreshThresholdMs;
}

export async function validateToken(): Promise<{ valid: boolean; user?: UserInfo }> {
  const tokens = loadTokens();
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

    const user: UserInfo = await response.json();
    return { valid: true, user };
  } catch (err) {
    console.error('[auth] Token validation failed:', err);
    return { valid: false };
  }
}

export async function refreshAccessToken(): Promise<{ success: boolean; user?: UserInfo }> {
  const tokens = loadTokens();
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

    const authResponse: AuthResponse = await response.json();

    if (!authResponse.success || !authResponse.data) {
      console.error('[auth] Token refresh returned unsuccessful response');
      clearTokens();
      return { success: false };
    }

    saveTokens(authResponse.data);
    return { success: true, user: authResponse.data.user };
  } catch (err) {
    console.error('[auth] Token refresh error:', err);
    return { success: false };
  }
}

export async function logout(): Promise<void> {
  const tokens = loadTokens();
  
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
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), config.networkTimeoutMs);
    
    // Use userinfo endpoint with OPTIONS to check connectivity without auth
    const response = await fetch(`${getBackendUrl()}/auth/userinfo`, {
      method: 'GET',
      signal: controller.signal,
    });
    
    clearTimeout(timeoutId);
    // Any response (even 401) means server is reachable
    return true;
  } catch {
    return false;
  }
}

export function getCurrentUserId(): string | null {
  const tokens = loadTokens();
  if (!tokens) return null;
  return memoryCache?.userId || getStore().get(STORE_KEY_USER_ID) || null;
}
