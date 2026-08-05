import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { requestAgentsApi } from '../../../electron/agents-api-request';

describe('requestAgentsApi', () => {
  it('refreshes an expired access token and retries a 401 once', async () => {
    let accessToken = 'expired-token';
    let refreshCalls = 0;
    const authorizationHeaders: string[] = [];
    const logEvents: Array<{ level: string; event: string; metadata?: Record<string, unknown> }> = [];

    const result = await requestAgentsApi('https://hub.test/api/v1/providers', undefined, {
      loadTokens: async () => ({
        accessToken,
        refreshToken: 'refresh-token',
        expiresAt: Date.now() + 60 * 60_000,
      }),
      refreshAccessToken: async () => {
        refreshCalls += 1;
        accessToken = 'fresh-token';
        return { success: true };
      },
      fetch: async (_url, init) => {
        authorizationHeaders.push(new Headers(init?.headers).get('authorization') || '');
        return authorizationHeaders.length === 1
          ? Response.json({ error: 'expired' }, { status: 401 })
          : Response.json({ success: true }, { status: 200 });
      },
      operation: 'provider-list',
      log: {
        info: (event, metadata) => logEvents.push({ level: 'info', event, metadata }),
        warn: (event, metadata) => logEvents.push({ level: 'warn', event, metadata }),
      },
    });

    assert.equal(result.status, 200);
    assert.equal(refreshCalls, 1);
    assert.deepEqual(authorizationHeaders, [
      'Bearer expired-token',
      'Bearer fresh-token',
    ]);
    assert.deepEqual(logEvents, [
      { level: 'warn', event: 'request-unauthorized', metadata: { operation: 'provider-list' } },
      { level: 'info', event: 'token-refresh-started', metadata: { operation: 'provider-list', reason: 'unauthorized' } },
      { level: 'info', event: 'token-refresh-succeeded', metadata: { operation: 'provider-list', reason: 'unauthorized' } },
      { level: 'info', event: 'request-retried', metadata: { operation: 'provider-list', status: 200 } },
    ]);
  });

  it('refreshes before sending when the token is close to expiry', async () => {
    let accessToken = 'expiring-token';
    const authorizationHeaders: string[] = [];
    const result = await requestAgentsApi('https://hub.test/api/v1/providers', undefined, {
      loadTokens: async () => ({
        accessToken,
        refreshToken: 'refresh-token',
        expiresAt: Date.now() + 60_000,
      }),
      refreshAccessToken: async () => {
        accessToken = 'fresh-token';
        return { success: true };
      },
      fetch: async (_url, init) => {
        authorizationHeaders.push(new Headers(init?.headers).get('authorization') || '');
        return Response.json({ success: true });
      },
    });

    assert.equal(result.status, 200);
    assert.deepEqual(authorizationHeaders, ['Bearer fresh-token']);
  });

  it('does not retry more than once when the refreshed token is also rejected', async () => {
    let fetchCalls = 0;
    let refreshCalls = 0;
    const result = await requestAgentsApi('https://hub.test/api/v1/providers', undefined, {
      loadTokens: async () => ({
        accessToken: refreshCalls ? 'fresh-token' : 'expired-token',
        refreshToken: 'refresh-token',
        expiresAt: Date.now() + 60 * 60_000,
      }),
      refreshAccessToken: async () => {
        refreshCalls += 1;
        return { success: true };
      },
      fetch: async () => {
        fetchCalls += 1;
        return Response.json({ error: 'unauthorized' }, { status: 401 });
      },
    });

    assert.equal(result.status, 401);
    assert.equal(refreshCalls, 1);
    assert.equal(fetchCalls, 2);
  });
});
