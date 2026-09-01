import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AuthAdapterError } from '../../../electron/auth-adapter';
import { createBuiltinAuthAdapter } from '../../../electron/builtin-auth-adapter';
import { createCasdoorAuthAdapter } from '../../../electron/casdoor-auth-adapter';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('builtin auth adapter', () => {
  it('uses bounded credential fields and camelCase token protocol', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      if (String(input).endsWith('/auth/logout')) return jsonResponse({ success: true });
      return jsonResponse({
        success: true,
        data: { accessToken: 'access', refreshToken: 'refresh-next', expiresIn: 3600 },
      });
    }) as typeof fetch;
    const adapter = createBuiltinAuthAdapter({ baseUrl: 'https://hub.example', fetch: fetchImpl });

    assert.deepEqual(await adapter.login({ kind: 'password', username: 'alice', password: 'secret' }), {
      accessToken: 'access', refreshToken: 'refresh-next', expiresIn: 3600,
    });
    await adapter.refresh('refresh-old');
    await adapter.logout({ accessToken: 'access', refreshToken: 'refresh-next' });

    assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), { username: 'alice', password: 'secret' });
    assert.deepEqual(JSON.parse(String(calls[1]?.init?.body)), { refreshToken: 'refresh-old' });
    assert.deepEqual(JSON.parse(String(calls[2]?.init?.body)), { refreshToken: 'refresh-next' });
    assert.equal(new Headers(calls[2]?.init?.headers).get('authorization'), 'Bearer access');
  });

  it('maps login status without exposing backend error text', async () => {
    for (const [status, code] of [[401, 'invalid_credentials'], [429, 'login_rate_limited']] as const) {
      const adapter = createBuiltinAuthAdapter({
        baseUrl: 'https://hub.example',
        fetch: (async () => jsonResponse({ error: 'secret backend detail' }, status)) as typeof fetch,
      });
      await assert.rejects(
        adapter.login({ kind: 'password', username: 'alice', password: 'bad' }),
        (error: unknown) => error instanceof AuthAdapterError && error.code === code && !error.message.includes('secret'),
      );
    }
  });
});

describe('Casdoor auth adapter', () => {
  it('normalizes the browser callback token response', async () => {
    const adapter = createCasdoorAuthAdapter({
      baseUrl: 'https://oauth.example',
      performBrowserLogin: async () => ({
        success: true,
        data: {
          access_token: 'access',
          refresh_token: 'refresh',
          expires_in: 3600,
        },
      }),
      fetch: (async () => { throw new Error('not used'); }) as typeof fetch,
    });

    assert.deepEqual(await adapter.login({ kind: 'browser' }), {
      accessToken: 'access', refreshToken: 'refresh', expiresIn: 3600,
    });
  });

  it('does not classify browser bridge failures as user cancellation', async () => {
    const adapter = createCasdoorAuthAdapter({
      baseUrl: 'https://oauth.example',
      performBrowserLogin: async () => { throw new Error('browser unavailable'); },
      fetch: (async () => { throw new Error('not used'); }) as typeof fetch,
    });

    await assert.rejects(
      adapter.login({ kind: 'browser' }),
      (error: unknown) => error instanceof AuthAdapterError
        && error.code === 'temporarily_unavailable',
    );
  });
});
