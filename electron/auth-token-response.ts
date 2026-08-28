import type { UserInfo } from '../src/types';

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
