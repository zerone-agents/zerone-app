import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { prepareOAuthAuthorization } from '../../../electron/oauth-login-preparation';

function redirectResponse(location?: string, status = 302): Response {
  return new Response(null, {
    status,
    headers: location ? { location } : undefined,
  });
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
});
