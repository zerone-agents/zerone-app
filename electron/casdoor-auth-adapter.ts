import { parseAuthTokenPairResponse } from './auth-token-response';
import {
  AuthAdapterError,
  type AuthAdapter,
} from './auth-adapter';
import type { LoginCommand } from './auth-types';

interface CasdoorAuthAdapterDependencies {
  baseUrl: string;
  performBrowserLogin: () => Promise<unknown>;
  fetch?: typeof fetch;
}

export function createCasdoorAuthAdapter(
  dependencies: CasdoorAuthAdapterDependencies,
): AuthAdapter {
  const fetchImpl = dependencies.fetch ?? fetch;

  return {
    presentationKind: 'browser',
    async login(command: LoginCommand) {
      if (command.kind !== 'browser') throw new AuthAdapterError('protocol_error');
      try {
        const response = await dependencies.performBrowserLogin();
        if (response === null) throw new AuthAdapterError('cancelled');
        return parseAuthTokenPairResponse(response);
      } catch (error) {
        if (error instanceof AuthAdapterError) throw error;
        throw new AuthAdapterError('temporarily_unavailable', { cause: error });
      }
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
        return parseAuthTokenPairResponse(await response.json());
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
