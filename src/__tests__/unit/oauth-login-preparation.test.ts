import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AuthAdapterError, type AuthAdapterErrorCode } from '../../../electron/auth-adapter';
import { prepareOAuthAuthorization } from '../../../electron/oauth-login-preparation';

function redirectResponse(location?: string, status = 302): Response {
  return new Response(null, {
    status,
    headers: location ? { location } : undefined,
  });
}

async function assertPreparationError(status: number, code: AuthAdapterErrorCode): Promise<void> {
  await assert.rejects(
    prepareOAuthAuthorization(
      'https://oauth.example/auth/login',
      (async () => redirectResponse(undefined, status)) as typeof fetch,
    ),
    (error: unknown) => error instanceof AuthAdapterError && error.code === code,
  );
}

describe('OAuth login preparation', () => {
  it('captures the server-generated state before opening the authorization URL', async () => {
    const authorizationUrl = 'https://casdoor.example/login/oauth/authorize?state=server-state';
    const calls: Array<{ url: string; redirect?: RequestRedirect }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), redirect: init?.redirect });
      return redirectResponse(authorizationUrl);
    }) as typeof fetch;

    assert.deepEqual(
      await prepareOAuthAuthorization('https://oauth.example/auth/login', fetchImpl),
      { authorizationUrl, state: 'server-state' },
    );
    assert.deepEqual(calls, [{
      url: 'https://oauth.example/auth/login',
      redirect: 'manual',
    }]);
  });

  it('rejects responses without a safe redirect and state', async () => {
    for (const response of [
      redirectResponse(undefined),
      redirectResponse('http://casdoor.example/login?state=x'),
      redirectResponse('https://casdoor.example/login'),
      redirectResponse('https://casdoor.example/login?state=x', 200),
    ]) {
      await assert.rejects(
        prepareOAuthAuthorization(
          'https://oauth.example/auth/login',
          (async () => response) as typeof fetch,
        ),
        /protocol_error/,
      );
    }
  });

  it('classifies rate limits and server failures as temporarily unavailable', async () => {
    for (const status of [429, 500, 503]) {
      await assertPreparationError(status, 'temporarily_unavailable');
    }
  });

  it('classifies other non-redirect responses as protocol errors', async () => {
    for (const status of [400, 401, 404]) {
      await assertPreparationError(status, 'protocol_error');
    }
  });
});
