import type { DeploymentConfig } from '../src/lib/deployment-config';
import type {
  AuthState,
  LoginCommand,
  LoginPresentation,
  UserInfo,
} from './auth-types';
import {
  AuthAdapterError,
  type AuthAdapter,
  type TokenPair,
} from './auth-adapter';
import type { AuthSessionStore, AuthSessionTokens } from './auth-session-store';

interface AuthCoordinatorDependencies {
  deployment: DeploymentConfig;
  adapter: AuthAdapter;
  sessionStore: AuthSessionStore;
  fetch?: typeof fetch;
}

export interface AuthCoordinator {
  getState(): AuthState;
  getLoginPresentation(): Promise<LoginPresentation>;
  restoreSession(): Promise<AuthState>;
  login(command: LoginCommand): Promise<AuthState>;
  logout(): Promise<void>;
  getUserInfo(): UserInfo | null;
  getAccessToken(): Promise<string | null>;
  refreshSession(): Promise<AuthState>;
  subscribe(listener: (state: AuthState) => void): () => void;
}

type ModeValidationResult = { ok: true } | { ok: false; state: AuthState };
type UserInfoResult = { ok: true; user: UserInfo } | { ok: false; state: AuthState };

function normalizeUserInfo(value: unknown): UserInfo | null {
  if (!value || typeof value !== 'object') return null;
  const body = value as Record<string, unknown>;
  const data = body.data;
  if (body.success !== true || !data || typeof data !== 'object') return null;
  const user = data as Record<string, unknown>;
  const id = user.user_id ?? user.id;
  const username = user.username ?? user.name ?? user.email;
  if (typeof id !== 'string' || !id || typeof username !== 'string' || !username) return null;

  return {
    id,
    username,
    email: typeof user.email === 'string' ? user.email : '',
    display_name: typeof user.display_name === 'string'
      ? user.display_name
      : typeof user.name === 'string'
        ? user.name
        : username,
    tenant_id: typeof user.tenant_id === 'string' ? user.tenant_id : '',
    org_id: typeof user.org_id === 'string' ? user.org_id : '',
    avatar: typeof user.avatar === 'string' ? user.avatar : undefined,
    roles: Array.isArray(user.roles) ? user.roles.filter((role): role is string => typeof role === 'string') : [],
    permissions: Array.isArray(user.permissions)
      ? user.permissions.filter((permission): permission is string => typeof permission === 'string')
      : [],
  };
}

export function createAuthCoordinator(
  dependencies: AuthCoordinatorDependencies,
): AuthCoordinator {
  const fetchImpl = dependencies.fetch ?? fetch;
  const listeners = new Set<(state: AuthState) => void>();
  let state: AuthState = { status: 'checking' };
  let userInfo: UserInfo | null = null;
  let modeValidated = false;
  let modeValidationPromise: Promise<ModeValidationResult> | null = null;
  let refreshPromise: Promise<AuthState> | null = null;
  let sessionGeneration = 0;
  let activeTokens: Pick<TokenPair, 'accessToken' | 'refreshToken'> | null = null;

  function publish(nextState: AuthState): AuthState {
    state = nextState;
    userInfo = nextState.status === 'authenticated' ? nextState.user : null;
    for (const listener of listeners) listener(nextState);
    return nextState;
  }

  async function performModeValidation(): Promise<ModeValidationResult> {
    try {
      const response = await fetchImpl(`${dependencies.deployment.hubUrl}/auth/mode`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        return {
          ok: false,
          state: {
            status: 'unavailable',
            reason: response.status >= 500
              ? 'auth_server_unavailable'
              : 'auth_temporarily_unavailable',
          },
        };
      }
      const body = await response.json() as {
        success?: unknown;
        data?: { mode?: unknown; initialized?: unknown };
      };
      const remoteMode = body.success === true ? body.data?.mode : undefined;
      if (remoteMode !== 'builtin' && remoteMode !== 'casdoor') {
        return {
          ok: false,
          state: { status: 'signed_out', reason: 'auth_protocol_error' },
        };
      }
      if (remoteMode !== dependencies.deployment.auth.mode) {
        return {
          ok: false,
          state: { status: 'misconfigured', reason: 'auth_mode_mismatch' },
        };
      }
      if (remoteMode === 'builtin') {
        if (typeof body.data?.initialized !== 'boolean') {
          return {
            ok: false,
            state: { status: 'signed_out', reason: 'auth_protocol_error' },
          };
        }
        if (!body.data.initialized) {
          return { ok: false, state: { status: 'uninitialized' } };
        }
      }
      modeValidated = true;
      return { ok: true };
    } catch {
      return {
        ok: false,
        state: { status: 'unavailable', reason: 'auth_server_unavailable' },
      };
    }
  }

  async function validateMode(): Promise<ModeValidationResult> {
    if (modeValidated) return { ok: true };
    if (!modeValidationPromise) {
      modeValidationPromise = performModeValidation().finally(() => {
        modeValidationPromise = null;
      });
    }
    return modeValidationPromise;
  }

  async function fetchUserInfo(accessToken: string, opGeneration: number): Promise<UserInfoResult> {
    try {
      const response = await fetchImpl(`${dependencies.deployment.hubUrl}/auth/userinfo`, {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      });
      if (response.status === 401) {
        if (opGeneration === sessionGeneration) {
          activeTokens = null;
          dependencies.sessionStore.clear();
        }
        return {
          ok: false,
          state: { status: 'signed_out', reason: 'session_expired' },
        };
      }
      if (!response.ok) {
        return {
          ok: false,
          state: { status: 'unavailable', reason: 'auth_temporarily_unavailable' },
        };
      }
      const user = normalizeUserInfo(await response.json());
      if (!user) {
        return {
          ok: false,
          state: { status: 'signed_out', reason: 'auth_protocol_error' },
        };
      }
      return { ok: true, user };
    } catch {
      return {
        ok: false,
        state: { status: 'unavailable', reason: 'auth_temporarily_unavailable' },
      };
    }
  }

  async function persistAndHydrate(
    tokens: TokenPair,
    userId = '',
    opGeneration = sessionGeneration,
  ): Promise<AuthState> {
    if (opGeneration !== sessionGeneration) return state;
    const saved = await dependencies.sessionStore.save({ ...tokens, userId });
    if (opGeneration !== sessionGeneration) return state;
    if (!saved) {
      return publish({ status: 'signed_out', reason: 'auth_protocol_error' });
    }
    activeTokens = { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken };
    const result = await fetchUserInfo(tokens.accessToken, opGeneration);
    if (opGeneration !== sessionGeneration) return state;
    if (!result.ok) return publish(result.state);
    await dependencies.sessionStore.save({ ...tokens, userId: result.user.id });
    if (opGeneration !== sessionGeneration) return state;
    return publish({ status: 'authenticated', user: result.user });
  }

  async function performRefresh(session: AuthSessionTokens, opGeneration: number): Promise<AuthState> {
    try {
      const tokens = await dependencies.adapter.refresh(session.refreshToken);
      if (opGeneration !== sessionGeneration) return state;
      activeTokens = { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken };
      return persistAndHydrate(tokens, session.userId, opGeneration);
    } catch (error) {
      if (opGeneration !== sessionGeneration) return state;
      if (error instanceof AuthAdapterError && (error.code === 'unauthorized' || error.code === 'invalid_credentials')) {
        activeTokens = null;
        dependencies.sessionStore.clear();
        return publish({ status: 'signed_out', reason: 'session_expired' });
      }
      if (error instanceof AuthAdapterError && error.code === 'protocol_error') {
        activeTokens = null;
        dependencies.sessionStore.clear();
        return publish({ status: 'signed_out', reason: 'auth_protocol_error' });
      }
      return publish({ status: 'unavailable', reason: 'auth_temporarily_unavailable' });
    }
  }

  function refresh(session: AuthSessionTokens, opGeneration = sessionGeneration): Promise<AuthState> {
    if (!refreshPromise) {
      const promise = performRefresh(session, opGeneration).finally(() => {
        if (refreshPromise === promise) refreshPromise = null;
      });
      refreshPromise = promise;
    }
    return refreshPromise;
  }

  async function restoreSession(): Promise<AuthState> {
    const opGeneration = sessionGeneration;
    publish({ status: 'checking' });
    const validation = await validateMode();
    if (opGeneration !== sessionGeneration) return state;
    if (!validation.ok) return publish(validation.state);

    const session = await dependencies.sessionStore.load();
    if (opGeneration !== sessionGeneration) return state;
    if (!session) return publish({ status: 'signed_out', reason: 'no_session' });
    activeTokens = { accessToken: session.accessToken, refreshToken: session.refreshToken };
    const expired = await dependencies.sessionStore.isAccessTokenExpired();
    if (opGeneration !== sessionGeneration) return state;
    if (expired) {
      return refresh(session, opGeneration);
    }
    const result = await fetchUserInfo(session.accessToken, opGeneration);
    if (opGeneration !== sessionGeneration) return state;
    if (!result.ok) return publish(result.state);
    return publish({ status: 'authenticated', user: result.user });
  }

  async function login(command: LoginCommand): Promise<AuthState> {
    if (command.kind !== dependencies.adapter.presentationKind) {
      return publish({ status: 'signed_out', reason: 'auth_protocol_error' });
    }
    const opGeneration = ++sessionGeneration;
    const validation = await validateMode();
    if (opGeneration !== sessionGeneration) return state;
    if (!validation.ok) return publish(validation.state);

    const normalizedCommand = command.kind === 'password'
      ? { ...command, username: command.username.trim() }
      : command;
    try {
      const tokens = await dependencies.adapter.login(normalizedCommand);
      if (opGeneration !== sessionGeneration) return state;
      return persistAndHydrate(tokens, '', opGeneration);
    } catch (error) {
      if (opGeneration !== sessionGeneration) return state;
      if (error instanceof AuthAdapterError) {
        if (error.code === 'cancelled') {
          return publish({ status: 'signed_out', reason: 'no_session' });
        }
        if (error.code === 'invalid_credentials') {
          return publish({ status: 'signed_out', reason: 'invalid_credentials' });
        }
        if (error.code === 'login_rate_limited') {
          return publish({ status: 'signed_out', reason: 'login_rate_limited' });
        }
        if (error.code === 'protocol_error') {
          return publish({ status: 'signed_out', reason: 'auth_protocol_error' });
        }
      }
      return publish({ status: 'unavailable', reason: 'auth_temporarily_unavailable' });
    }
  }

  async function logout(): Promise<void> {
    sessionGeneration += 1;
    const sessionToRevoke = activeTokens;
    activeTokens = null;
    refreshPromise = null;
    dependencies.sessionStore.clear();
    publish({ status: 'signed_out', reason: 'no_session' });
    try {
      if (modeValidated && sessionToRevoke) {
        await dependencies.adapter.logout({
          accessToken: sessionToRevoke.accessToken,
          refreshToken: sessionToRevoke.refreshToken,
        });
      }
    } catch {
      // Remote logout is best effort. Local credentials were already removed synchronously.
    }
  }

  async function getAccessToken(): Promise<string | null> {
    const opGeneration = sessionGeneration;
    if (!modeValidated || state.status !== 'authenticated') {
      const restored = await restoreSession();
      if (opGeneration !== sessionGeneration) return null;
      if (restored.status !== 'authenticated') return null;
    }
    const session = await dependencies.sessionStore.load();
    if (opGeneration !== sessionGeneration || !session) return null;
    const expired = await dependencies.sessionStore.isAccessTokenExpired(5 * 60 * 1000);
    if (opGeneration !== sessionGeneration) return null;
    if (expired) {
      const refreshed = await refresh(session, opGeneration);
      if (opGeneration !== sessionGeneration || refreshed.status !== 'authenticated') return null;
      const nextSession = await dependencies.sessionStore.load();
      return opGeneration === sessionGeneration ? nextSession?.accessToken ?? null : null;
    }
    return session.accessToken;
  }

  async function refreshSession(): Promise<AuthState> {
    const opGeneration = sessionGeneration;
    const validation = await validateMode();
    if (opGeneration !== sessionGeneration) return state;
    if (!validation.ok) return publish(validation.state);
    const session = await dependencies.sessionStore.load();
    if (opGeneration !== sessionGeneration) return state;
    if (!session) return publish({ status: 'signed_out', reason: 'no_session' });
    return refresh(session, opGeneration);
  }

  return {
    getState: () => state,
    getLoginPresentation: async () => {
      const validation = await validateMode();
      if (!validation.ok) {
        publish(validation.state);
      } else if (state.status === 'uninitialized' || state.status === 'unavailable') {
        await restoreSession();
      }
      return {
        kind: dependencies.adapter.presentationKind,
        deploymentName: dependencies.deployment.name,
      };
    },
    restoreSession,
    login,
    logout,
    getUserInfo: () => userInfo,
    getAccessToken,
    refreshSession,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
