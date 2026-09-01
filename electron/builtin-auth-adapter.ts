import { parseAuthTokenPairResponse } from './auth-token-response';
import {
  AuthAdapterError,
  type AuthAdapter,
  type TokenPair,
} from './auth-adapter';
import type { LoginCommand } from './auth-types';
import { classifyAuthHttpError, type AuthHttpErrorContext } from './auth-http-error';

interface BuiltinAuthAdapterDependencies {
  baseUrl: string;
  fetch?: typeof fetch;
}

export function createBuiltinAuthAdapter(
  dependencies: BuiltinAuthAdapterDependencies,
): AuthAdapter {
  const fetchImpl = dependencies.fetch ?? fetch;

  async function requestToken(
    path: '/auth/login' | '/auth/refresh',
    body: Record<string, string>,
    context: AuthHttpErrorContext,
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
      if (!response.ok) throw classifyAuthHttpError(response.status, context);
      return parseAuthTokenPairResponse(await response.json());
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
      }, 'credential_login');
    },
    refresh(refreshToken: string) {
      return requestToken('/auth/refresh', { refreshToken }, 'authenticated');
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
        if (!response.ok) {
          const error = classifyAuthHttpError(response.status, 'authenticated');
          if (error.code === 'temporarily_unavailable') throw error;
        }
      } catch (error) {
        if (error instanceof AuthAdapterError) throw error;
        throw new AuthAdapterError('temporarily_unavailable', { cause: error });
      }
    },
  };
}
