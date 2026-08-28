import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAuthTokenResponse } from '../../../electron/auth-token-response';

describe('normalizeAuthTokenResponse', () => {
  it('normalizes the camelCase token pair returned by Agent Hub refresh', () => {
    assert.deepEqual(normalizeAuthTokenResponse({
      accessToken: 'access-next',
      refreshToken: 'refresh-next',
      expiresIn: 7200,
    }), {
      accessToken: 'access-next',
      refreshToken: 'refresh-next',
      expiresIn: 7200,
      user: undefined,
    });
  });

  it('accepts the snake_case login response', () => {
    const user = { id: 'user-1' };
    assert.deepEqual(normalizeAuthTokenResponse({
      access_token: 'access-login',
      refresh_token: 'refresh-login',
      expires_in: 3600,
      user,
    }), {
      accessToken: 'access-login',
      refreshToken: 'refresh-login',
      expiresIn: 3600,
      user,
    });
  });

  it('rejects missing or empty tokens before encryption', () => {
    assert.equal(normalizeAuthTokenResponse({ accessToken: 'access-only' }), null);
    assert.equal(normalizeAuthTokenResponse({ accessToken: '', refreshToken: 'refresh' }), null);
    assert.equal(normalizeAuthTokenResponse(null), null);
  });
});
