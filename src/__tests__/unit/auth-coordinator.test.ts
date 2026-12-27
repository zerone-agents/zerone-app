import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AuthAdapterError,
  type AuthAdapter,
  type TokenPair,
} from '../../../electron/auth-adapter';
import { createAuthCoordinator } from '../../../electron/auth-coordinator';
import type { AuthSessionStore, AuthSessionTokens } from '../../../electron/auth-session-store';
import type { DeploymentConfig } from '../../lib/deployment-config';

const deployment: DeploymentConfig = {
  schemaVersion: 1,
  id: 'acme-private',
  name: 'Acme Private',
  hubUrl: 'https://hub.acme.example',
  updates: { enabled: false },
  auth: { mode: 'builtin', baseUrl: 'https://hub.acme.example' },
  fingerprint: 'a'.repeat(64),
  sourcePath: '/test/deployment.yaml',
};

const USERINFO = {
  success: true,
  data: {
    user_id: 'user-1',
    username: 'alice',
    email: 'alice@example.com',
    display_name: 'Alice',
    tenant_id: 'default',
    org_id: '',
    roles: ['admin'],
    permissions: ['agents:read'],
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createSessionHarness(initial: AuthSessionTokens | null = null) {
  let value = initial;
  let loadCount = 0;
  let clearCount = 0;
  const sessionStore: AuthSessionStore = {
    initialize() {},
    async save(input) {
      value = {
        accessToken: input.accessToken,
        refreshToken: input.refreshToken,
        expiresAt: Date.now() + input.expiresIn * 1000,
        userId: input.userId ?? '',
      };
      return true;
    },
    async load() {
      loadCount += 1;
      return value;
    },
    clear() {
      clearCount += 1;
      value = null;
    },
    async isAccessTokenExpired(thresholdMs = 0) {
      return !value || Date.now() >= value.expiresAt - thresholdMs;
    },
  };
  return {
    sessionStore,
    get value() { return value; },
    get loadCount() { return loadCount; },
    get clearCount() { return clearCount; },
  };
}

function createAdapter(overrides: Partial<AuthAdapter> = {}): AuthAdapter {
  return {
    presentationKind: 'password',
    login: async () => ({ accessToken: 'access-login', refreshToken: 'refresh-login', expiresIn: 3600 }),
    refresh: async () => ({ accessToken: 'access-next', refreshToken: 'refresh-next', expiresIn: 3600 }),
    logout: async () => {},
    ...overrides,
  };
}

function createFetch(modeBody: unknown = { success: true, data: { mode: 'builtin', initialized: true } }) {
  const calls: Array<{ url: string; authorization?: string }> = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      authorization: new Headers(init?.headers).get('authorization') ?? undefined,
    });
    if (url.endsWith('/auth/mode')) return jsonResponse(modeBody);
    if (url.endsWith('/auth/userinfo')) return jsonResponse(USERINFO);
    throw new Error(`Unexpected URL: ${url}`);
  };
  return { calls, fetchImpl: fetchImpl as typeof fetch };
}

describe('auth coordinator', () => {
  it('validates anonymous Hub mode before reading the stored session', async () => {
    const sessions = createSessionHarness(null);
    const remote = createFetch();
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter(),
      sessionStore: sessions.sessionStore,
      fetch: remote.fetchImpl,
    });

    const state = await coordinator.restoreSession();

    assert.deepEqual(state, { status: 'signed_out', reason: 'no_session' });
    assert.equal(remote.calls[0]?.url, 'https://hub.acme.example/auth/mode');
    assert.equal(remote.calls[0]?.authorization, undefined);
    assert.equal(sessions.loadCount, 1);
  });

  it('does not read a session when mode mismatches or builtin is uninitialized', async () => {
    for (const modeBody of [
      { success: true, data: { mode: 'casdoor' } },
      { success: true, data: { mode: 'builtin', initialized: false } },
    ]) {
      const sessions = createSessionHarness({
        accessToken: 'must-not-read',
        refreshToken: 'must-not-read',
        expiresAt: Date.now() + 60_000,
        userId: 'user-1',
      });
      const remote = createFetch(modeBody);
      const coordinator = createAuthCoordinator({
        deployment,
        adapter: createAdapter(),
        sessionStore: sessions.sessionStore,
        fetch: remote.fetchImpl,
      });

      const state = await coordinator.restoreSession();
      assert.equal(state.status, modeBody.data.mode === 'casdoor' ? 'misconfigured' : 'uninitialized');
      assert.equal(sessions.loadCount, 0);
    }
  });

  it('logs into builtin with a trimmed username then hydrates userinfo from the Hub', async () => {
    const sessions = createSessionHarness();
    const remote = createFetch();
    let receivedCommand: unknown;
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter({
        login: async (command) => {
          receivedCommand = command;
          return { accessToken: 'access-login', refreshToken: 'refresh-login', expiresIn: 3600 };
        },
      }),
      sessionStore: sessions.sessionStore,
      fetch: remote.fetchImpl,
    });

    const state = await coordinator.login({ kind: 'password', username: ' alice ', password: ' secret ' });

    assert.deepEqual(receivedCommand, { kind: 'password', username: 'alice', password: ' secret ' });
    assert.equal(state.status, 'authenticated');
    assert.equal(state.status === 'authenticated' ? state.user.tenant_id : '', 'default');
    assert.equal(sessions.value?.accessToken, 'access-login');
    assert.equal(remote.calls.at(-1)?.url, 'https://hub.acme.example/auth/userinfo');
    assert.equal(remote.calls.at(-1)?.authorization, 'Bearer access-login');
  });

  it('maps invalid credentials and mode discovery outages to stable states', async () => {
    const sessions = createSessionHarness();
    const badCredentials = createAuthCoordinator({
      deployment,
      adapter: createAdapter({
        login: async () => { throw new AuthAdapterError('invalid_credentials'); },
      }),
      sessionStore: sessions.sessionStore,
      fetch: createFetch().fetchImpl,
    });
    assert.deepEqual(await badCredentials.login({ kind: 'password', username: 'alice', password: 'bad' }), {
      status: 'signed_out',
      reason: 'invalid_credentials',
    });

    const unavailable = createAuthCoordinator({
      deployment,
      adapter: createAdapter(),
      sessionStore: sessions.sessionStore,
      fetch: (async () => { throw new Error('offline'); }) as typeof fetch,
    });
    assert.deepEqual(await unavailable.restoreSession(), {
      status: 'unavailable',
      reason: 'auth_server_unavailable',
    });
  });

  it('single-flights refresh and stores the rotated token pair', async () => {
    const sessions = createSessionHarness({
      accessToken: 'expired-access',
      refreshToken: 'refresh-old',
      expiresAt: Date.now() - 1,
      userId: 'user-1',
    });
    const remote = createFetch();
    let refreshCalls = 0;
    let releaseRefresh!: (tokens: TokenPair) => void;
    const refreshResult = new Promise<TokenPair>((resolve) => { releaseRefresh = resolve; });
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter({
        refresh: async () => {
          refreshCalls += 1;
          return refreshResult;
        },
      }),
      sessionStore: sessions.sessionStore,
      fetch: remote.fetchImpl,
    });

    const first = coordinator.restoreSession();
    const second = coordinator.restoreSession();
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseRefresh({ accessToken: 'access-next', refreshToken: 'refresh-next', expiresIn: 3600 });
    const states = await Promise.all([first, second]);

    assert.equal(refreshCalls, 1);
    assert.ok(states.every((state) => state.status === 'authenticated'));
    assert.equal(sessions.value?.accessToken, 'access-next');
    assert.equal(sessions.value?.refreshToken, 'refresh-next');
  });

  it('clears a session on userinfo 401 but preserves it on temporary network failure', async () => {
    for (const scenario of ['unauthorized', 'offline'] as const) {
      const sessions = createSessionHarness({
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresAt: Date.now() + 60_000,
        userId: 'user-1',
      });
      const fetchImpl = (async (input: string | URL | Request) => {
        if (String(input).endsWith('/auth/mode')) {
          return jsonResponse({ success: true, data: { mode: 'builtin', initialized: true } });
        }
        if (scenario === 'unauthorized') return jsonResponse({ success: false }, 401);
        throw new Error('offline');
      }) as typeof fetch;
      const coordinator = createAuthCoordinator({
        deployment,
        adapter: createAdapter(),
        sessionStore: sessions.sessionStore,
        fetch: fetchImpl,
      });

      const state = await coordinator.restoreSession();
      if (scenario === 'unauthorized') {
        assert.deepEqual(state, { status: 'signed_out', reason: 'session_expired' });
        assert.equal(sessions.value, null);
      } else {
        assert.deepEqual(state, { status: 'unavailable', reason: 'auth_temporarily_unavailable' });
        assert.equal(sessions.value?.accessToken, 'access');
      }
    }
  });

  it('retries a preserved session when the unavailable screen requests presentation again', async () => {
    const sessions = createSessionHarness({
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: Date.now() + 60_000,
      userId: 'user-1',
    });
    let userInfoAttempts = 0;
    const fetchImpl = (async (input: string | URL | Request) => {
      if (String(input).endsWith('/auth/mode')) {
        return jsonResponse({ success: true, data: { mode: 'builtin', initialized: true } });
      }
      userInfoAttempts += 1;
      if (userInfoAttempts === 1) throw new Error('offline');
      return jsonResponse(USERINFO);
    }) as typeof fetch;
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter(),
      sessionStore: sessions.sessionStore,
      fetch: fetchImpl,
    });

    assert.equal((await coordinator.restoreSession()).status, 'unavailable');
    await coordinator.getLoginPresentation();

    assert.equal(coordinator.getState().status, 'authenticated');
    assert.equal(userInfoAttempts, 2);
  });

  it('always clears the local session when remote logout fails', async () => {
    const sessions = createSessionHarness({
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: Date.now() + 60_000,
      userId: 'user-1',
    });
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter({ logout: async () => { throw new Error('offline'); } }),
      sessionStore: sessions.sessionStore,
      fetch: createFetch().fetchImpl,
    });

    await coordinator.logout();

    assert.equal(sessions.value, null);
    assert.equal(coordinator.getState().status, 'signed_out');
  });

  it('does not re-publish authenticated when logout races with an in-flight save during login', async () => {
    let releaseSave!: (saved: boolean) => void;
    let savedValue: AuthSessionTokens | null = null;
    const sessionStore: AuthSessionStore = {
      initialize() {},
      save(input) {
        return new Promise<boolean>((resolve) => {
          releaseSave = (saved) => {
            if (saved) {
              savedValue = {
                accessToken: input.accessToken,
                refreshToken: input.refreshToken,
                expiresAt: Date.now() + input.expiresIn * 1000,
                userId: input.userId ?? '',
              };
            }
            resolve(saved);
          };
        });
      },
      async load() { return savedValue; },
      clear() { savedValue = null; },
      async isAccessTokenExpired(thresholdMs = 0) {
        return !savedValue || Date.now() >= savedValue.expiresAt - thresholdMs;
      },
    };
    const publishedStatuses: string[] = [];
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter(),
      sessionStore,
      fetch: createFetch().fetchImpl,
    });
    coordinator.subscribe((next) => publishedStatuses.push(next.status));

    const loginPromise = coordinator.login({ kind: 'password', username: 'alice', password: 'secret' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await coordinator.logout();
    releaseSave(true);

    const loginState = await loginPromise;
    assert.equal(loginState.status, 'signed_out');
    assert.equal(coordinator.getState().status, 'signed_out');
    assert.ok(!publishedStatuses.includes('authenticated'));
  });

  it('prevents an in-flight refresh from restoring credentials after logout finishes', async () => {
    const sessions = createSessionHarness({
      accessToken: 'access-a',
      refreshToken: 'refresh-a',
      expiresAt: Date.now() + 60_000,
      userId: 'user-a',
    });
    let releaseLogout!: () => void;
    let releaseRefresh!: (tokens: TokenPair) => void;
    let refreshCalled = false;
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter({
        logout: () => new Promise<void>((resolve) => { releaseLogout = resolve; }),
        refresh: () => {
          refreshCalled = true;
          return new Promise<TokenPair>((resolve) => { releaseRefresh = resolve; });
        },
      }),
      sessionStore: sessions.sessionStore,
      fetch: createFetch().fetchImpl,
    });

    assert.equal((await coordinator.restoreSession()).status, 'authenticated');

    const refreshPromise = coordinator.refreshSession();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(refreshCalled, true);

    const logoutPromise = coordinator.logout();
    releaseLogout();
    await logoutPromise;

    assert.equal(coordinator.getState().status, 'signed_out');
    assert.equal(await sessions.sessionStore.load(), null);

    releaseRefresh({ accessToken: 'access-stale', refreshToken: 'refresh-stale', expiresIn: 3600 });
    await refreshPromise;

    assert.equal(coordinator.getState().status, 'signed_out');
    assert.equal(await sessions.sessionStore.load(), null);
  });

  it('clears account A even when concurrent login B fails with invalid credentials', async () => {
    const sessions = createSessionHarness({
      accessToken: 'access-a',
      refreshToken: 'refresh-a',
      expiresAt: Date.now() + 60_000,
      userId: 'user-a',
    });
    let releaseLogout!: () => void;
    let rejectLogin!: (error: Error) => void;
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter({
        logout: () => new Promise<void>((resolve) => { releaseLogout = resolve; }),
        login: () => new Promise<TokenPair>((_resolve, reject) => { rejectLogin = reject; }),
      }),
      sessionStore: sessions.sessionStore,
      fetch: createFetch().fetchImpl,
    });

    assert.equal((await coordinator.restoreSession()).status, 'authenticated');

    const logoutPromise = coordinator.logout();
    const loginPromise = coordinator.login({ kind: 'password', username: 'bob', password: 'wrong' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    rejectLogin(new AuthAdapterError('invalid_credentials'));
    releaseLogout();
    await Promise.all([logoutPromise, loginPromise]);

    assert.equal(await sessions.sessionStore.load(), null);
    assert.deepEqual(await coordinator.restoreSession(), { status: 'signed_out', reason: 'no_session' });
  });

  it('keeps account B authenticated when a late logout for account A finishes', async () => {
    const sessions = createSessionHarness({
      accessToken: 'access-a',
      refreshToken: 'refresh-a',
      expiresAt: Date.now() + 60_000,
      userId: 'user-a',
    });
    let releaseLogout!: () => void;
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter({
        logout: () => new Promise<void>((resolve) => { releaseLogout = resolve; }),
        login: async () => ({ accessToken: 'access-b', refreshToken: 'refresh-b', expiresIn: 3600 }),
      }),
      sessionStore: sessions.sessionStore,
      fetch: createFetch().fetchImpl,
    });

    assert.equal((await coordinator.restoreSession()).status, 'authenticated');

    const logoutPromise = coordinator.logout();
    const loginPromise = coordinator.login({ kind: 'password', username: 'bob', password: 'secret' });
    const loginState = await loginPromise;
    assert.equal(loginState.status, 'authenticated');

    releaseLogout();
    await logoutPromise;

    assert.equal(coordinator.getState().status, 'authenticated');
    const stored = await sessions.sessionStore.load();
    assert.equal(stored?.accessToken, 'access-b');
    assert.equal(stored?.refreshToken, 'refresh-b');
  });

  it('revokes issued tokens on logout even when userinfo returned 503 during login', async () => {
    const sessions = createSessionHarness();
    const revoked: Array<{ accessToken: string; refreshToken: string }> = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      if (String(input).endsWith('/auth/mode')) {
        return jsonResponse({ success: true, data: { mode: 'builtin', initialized: true } });
      }
      return jsonResponse({ success: false }, 503);
    }) as typeof fetch;
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter({
        login: async () => ({ accessToken: 'access-503', refreshToken: 'refresh-503', expiresIn: 3600 }),
        logout: async (tokens) => { revoked.push(tokens); },
      }),
      sessionStore: sessions.sessionStore,
      fetch: fetchImpl,
    });

    const loginState = await coordinator.login({ kind: 'password', username: 'alice', password: 'secret' });
    assert.equal(loginState.status, 'unavailable');

    await coordinator.logout();

    assert.equal(await sessions.sessionStore.load(), null);
    assert.deepEqual(revoked, [{ accessToken: 'access-503', refreshToken: 'refresh-503' }]);
  });

  it('revokes rotated tokens on logout after refresh', async () => {
    const sessions = createSessionHarness({
      accessToken: 'access-old',
      refreshToken: 'refresh-old',
      expiresAt: Date.now() + 60_000,
      userId: 'user-1',
    });
    const revoked: Array<{ accessToken: string; refreshToken: string }> = [];
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter({
        refresh: async () => ({ accessToken: 'access-rotated', refreshToken: 'refresh-rotated', expiresIn: 3600 }),
        logout: async (tokens) => { revoked.push(tokens); },
      }),
      sessionStore: sessions.sessionStore,
      fetch: createFetch().fetchImpl,
    });

    assert.equal((await coordinator.restoreSession()).status, 'authenticated');
    assert.equal((await coordinator.refreshSession()).status, 'authenticated');

    await coordinator.logout();

    assert.deepEqual(revoked, [{ accessToken: 'access-rotated', refreshToken: 'refresh-rotated' }]);
  });

  it('preserves account B single-flight refresh when stale account A refresh settles', async () => {
    const sessions = createSessionHarness({
      accessToken: 'access-a',
      refreshToken: 'refresh-a',
      expiresAt: Date.now() + 60_000,
      userId: 'user-a',
    });
    let refreshCalls = 0;
    let releaseRefreshA!: (tokens: TokenPair) => void;
    let releaseRefreshB!: (tokens: TokenPair) => void;
    const coordinator = createAuthCoordinator({
      deployment,
      adapter: createAdapter({
        login: async () => ({ accessToken: 'access-b', refreshToken: 'refresh-b', expiresIn: 3600 }),
        refresh: (refreshToken) => {
          refreshCalls += 1;
          if (refreshToken === 'refresh-a') {
            return new Promise<TokenPair>((resolve) => { releaseRefreshA = resolve; });
          }
          return new Promise<TokenPair>((resolve) => { releaseRefreshB = resolve; });
        },
      }),
      sessionStore: sessions.sessionStore,
      fetch: createFetch().fetchImpl,
    });

    assert.equal((await coordinator.restoreSession()).status, 'authenticated');
    const refreshAPromise = coordinator.refreshSession();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(refreshCalls, 1);

    await coordinator.logout();
    assert.equal((await coordinator.login({ kind: 'password', username: 'bob', password: 'secret' })).status, 'authenticated');

    const refreshBFirst = coordinator.refreshSession();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(refreshCalls, 2);

    releaseRefreshA({ accessToken: 'access-a-new', refreshToken: 'refresh-a-new', expiresIn: 3600 });
    await refreshAPromise;

    const refreshBSecond = coordinator.refreshSession();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(refreshCalls, 2);

    releaseRefreshB({ accessToken: 'access-b-new', refreshToken: 'refresh-b-new', expiresIn: 3600 });
    const [b1, b2] = await Promise.all([refreshBFirst, refreshBSecond]);
    assert.equal(b1.status, 'authenticated');
    assert.equal(b2.status, 'authenticated');
    assert.equal(refreshCalls, 2);
  });
});
