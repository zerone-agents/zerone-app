import { normalizeAuthTokenResponse } from './auth-token-response';
import {
  AuthAdapterError,
  type AuthAdapter,
  type TokenPair,
} from './auth-adapter';
import type { LoginCommand } from './auth-types';

interface CasdoorAuthAdapterDependencies {
  baseUrl: string;
  performBrowserLogin: () => Promise<unknown>;
  fetch?: typeof fetch;
}

function parseTokenPair(response: unknown): TokenPair {
  const body = response && typeof response === 'object' ? response as Record<string, unknown> : null;
  const payload = body?.success === true ? body.data : undefined;
  const normalized = normalizeAuthTokenResponse(payload);
  if (!normalized || !normalized.expiresIn || normalized.expiresIn <= 0) {
    throw new AuthAdapterError('protocol_error');
  }
  return {
    accessToken: normalized.accessToken,
    refreshToken: normalized.refreshToken,
    expiresIn: normalized.expiresIn,
  };
}

export function createCasdoorAuthAdapter(
  dependencies: CasdoorAuthAdapterDependencies,
): AuthAdapter {
  const fetchImpl = dependencies.fetch ?? fetch;

  return {
    presentationKind: 'browser',
    async login(command: LoginCommand) {
      if (command.kind !== 'browser') throw new AuthAdapterError('protocol_error');
      const response = await dependencies.performBrowserLogin();
      if (response === null) throw new AuthAdapterError('cancelled');
      return parseTokenPair(response);
    },
    async refresh(refreshToken: string) {
      try {
        const response = await fetchImpl(`${dependencies.baseUrl}/auth/refresh`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ refresh_token: refreshToken }),
        });
        if (response.status === 401) throw new AuthAdapterError('unauthorized');
        if (!response.ok) {
          throw new AuthAdapterError(
            response.status === 429 || response.status >= 500
              ? 'temporarily_unavailable'
              : 'protocol_error',
          );
        }
        return parseTokenPair(await response.json());
      } catch (error) {
        if (error instanceof AuthAdapterError) throw error;
        throw new AuthAdapterError('temporarily_unavailable', { cause: error });
      }
    },
    async logout(tokens) {
      try {
        await fetchImpl(`${dependencies.baseUrl}/auth/logout`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokens.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ refresh_token: tokens.refreshToken }),
        });
      } catch (error) {
        throw new AuthAdapterError('temporarily_unavailable', { cause: error });
      }
    },
  };
}
