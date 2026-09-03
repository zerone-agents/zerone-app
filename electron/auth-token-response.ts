import type { UserInfo } from '../src/types';
import { AuthAdapterError, type TokenPair } from './auth-adapter';

export interface NormalizedAuthTokenResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn?: number;
  user?: UserInfo;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function normalizeAuthTokenResponse(input: unknown): NormalizedAuthTokenResponse | null {
  if (!input || typeof input !== 'object') return null;

  const response = input as Record<string, unknown>;
  const accessToken = nonEmptyString(response.accessToken ?? response.access_token);
  const refreshToken = nonEmptyString(response.refreshToken ?? response.refresh_token);

  if (!accessToken || !refreshToken) return null;

  const rawExpiresIn = response.expiresIn ?? response.expires_in;
  const expiresIn = typeof rawExpiresIn === 'number' && Number.isFinite(rawExpiresIn)
    ? rawExpiresIn
    : undefined;

  return {
    accessToken,
    refreshToken,
    expiresIn,
    user: response.user as UserInfo | undefined,
  };
}

export function parseAuthTokenPairResponse(value: unknown): TokenPair {
  const body = value && typeof value === 'object'
    ? value as Record<string, unknown>
    : null;
  const normalized = normalizeAuthTokenResponse(body?.success === true ? body.data : undefined);
  if (!normalized?.expiresIn || normalized.expiresIn <= 0) {
    throw new AuthAdapterError('protocol_error');
  }
  return {
    accessToken: normalized.accessToken,
    refreshToken: normalized.refreshToken,
    expiresIn: normalized.expiresIn,
  };
}
