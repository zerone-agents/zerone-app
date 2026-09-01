import { normalizeAuthTokenResponse } from './auth-token-response';
import {
  AuthAdapterError,
  type AuthAdapter,
  type TokenPair,
} from './auth-adapter';
import type { LoginCommand } from './auth-types';

interface BuiltinAuthAdapterDependencies {
  baseUrl: string;
  fetch?: typeof fetch;
}

function mapResponseError(status: number, operation: 'login' | 'refresh'): AuthAdapterError {
  if (status === 401) {
    return new AuthAdapterError(operation === 'login' ? 'invalid_credentials' : 'unauthorized');
  }
  if (status === 429 && operation === 'login') {
    return new AuthAdapterError('login_rate_limited');
  }
  if (status === 429) return new AuthAdapterError('temporarily_unavailable');
  if (status >= 500) return new AuthAdapterError('temporarily_unavailable');
  return new AuthAdapterError('protocol_error');
}

function parseTokenPair(value: unknown): TokenPair {
  const body = value && typeof value === 'object' ? value as Record<string, unknown> : null;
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

export function createBuiltinAuthAdapter(
  dependencies: BuiltinAuthAdapterDependencies,
): AuthAdapter {
  const fetchImpl = dependencies.fetch ?? fetch;

  async function requestToken(
    path: '/auth/login' | '/auth/refresh',
    body: Record<string, string>,
    operation: 'login' | 'refresh',
  ): Promise<TokenPair> {
    try {
      const response = await fetchImpl(`${dependencies.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw mapResponseError(response.status, operation);
      return parseTokenPair(await response.json());
    } catch (error) {
      if (error instanceof AuthAdapterError) throw error;
      throw new AuthAdapterError('temporarily_unavailable', { cause: error });
    }
  }

  return {
    presentationKind: 'password',
    login(command: LoginCommand) {
      if (command.kind !== 'password') {
        throw new AuthAdapterError('protocol_error');
      }
      return requestToken('/auth/login', {
        username: command.username,
        password: command.password,
      }, 'login');
    },
    refresh(refreshToken: string) {
      return requestToken('/auth/refresh', { refreshToken }, 'refresh');
    },
    async logout(tokens) {
      try {
        const response = await fetchImpl(`${dependencies.baseUrl}/auth/logout`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokens.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ refreshToken: tokens.refreshToken }),
        });
        if (!response.ok && response.status >= 500) {
          throw new AuthAdapterError('temporarily_unavailable');
        }
      } catch (error) {
        if (error instanceof AuthAdapterError) throw error;
        throw new AuthAdapterError('temporarily_unavailable', { cause: error });
      }
    },
  };
}
