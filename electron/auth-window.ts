/**
 * Authentication module for browser-based OAuth 2.0 login.
 * macOS development uses a session-scoped callback instead of Launch Services.
 */

import { app, shell } from 'electron';
import path from 'node:path';
import { getBackendUrl, getLoginWindowUrl } from './config';
import type { AuthResponse } from '../src/types';
import { AuthAdapterError } from './auth-adapter';
import { OAuthAttemptTracker, type OAuthAttempt } from './oauth-attempt-tracker';
import { prepareOAuthAuthorization } from './oauth-login-preparation';
import { classifyAuthHttpError } from './auth-http-error';

const loginAttempts = new OAuthAttemptTracker<AuthResponse>();

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const CALLBACK_PATH = '/auth/callback';

async function exchangeCodeForToken(code: string, state: string): Promise<AuthResponse> {
  const backendUrl = getBackendUrl();
  const callbackUrl = `${backendUrl}${CALLBACK_PATH}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;

  try {
    const response = await fetch(callbackUrl, {
      headers: {
        'Accept': 'application/json',
      },
    });

    if (!response.ok) {
      console.error('[auth-window] Token exchange failed:', response.status, response.statusText);
      throw classifyAuthHttpError(response.status, 'public');
    }

    const body: unknown = await response.json();

    if (!body || typeof body !== 'object') {
      console.error('[auth-window] Invalid response body');
      throw new AuthAdapterError('protocol_error');
    }

    const data = body as Record<string, unknown>;
    const d = (data.data || data) as Record<string, unknown>;

    if (!d.accessToken && !d.access_token) {
      console.error('[auth-window] Token exchange response did not contain an access token');
      throw new AuthAdapterError('protocol_error');
    }

    const user = d.user as Record<string, unknown> | undefined;

    return {
      success: true,
      data: {
        access_token: (d.accessToken || d.access_token) as string,
        refresh_token: (d.refreshToken || d.refresh_token) as string,
        id_token: (d.token || d.id_token) as string,
        token_type: 'Bearer',
        expires_in: (d.expiresIn || d.expires_in) as number,
        service_endpoint: '',
        user: {
          id: String(user?.id || ''),
          username: String(user?.name || user?.username || ''),
          email: String(user?.email || ''),
          display_name: String(user?.name || user?.display_name || user?.username || ''),
          tenant_id: String(d.tenant_id || ''),
          org_id: String(d.org_id || ''),
          avatar: (user?.avatar as string) || undefined,
          roles: [],
          permissions: [],
        },
      },
    };
  } catch (err) {
    console.error('[auth-window] Token exchange error:', err);
    if (err instanceof AuthAdapterError) throw err;
    throw new AuthAdapterError('temporarily_unavailable', { cause: err });
  }
}

export function resolveOAuthCallback(code: string, state: string): void {
  const attempt = loginAttempts.claimCurrent(state);
  if (!attempt) {
    console.warn('[auth-window] Received OAuth callback without a matching login attempt');
    return;
  }

  console.log('[auth-window] Received matching OAuth callback, exchanging token');

  (async () => {
    try {
      const authResponse = await exchangeCodeForToken(code, state);
      console.log('[auth-window] Login successful');
      attempt.resolve(authResponse);
    } catch (error) {
      attempt.reject(error instanceof AuthAdapterError
        ? error
        : new AuthAdapterError('temporarily_unavailable', { cause: error }));
    }
  })();
}

export function usesMacDevWebAuth(): boolean {
  return process.platform === 'darwin' && !app.isPackaged;
}

interface MacWebAuth {
  start(url: string, complete: (callback: string | null) => void): void;
  cancel(): void;
}

function startMacDevLogin(attempt: OAuthAttempt<AuthResponse>, url: string): void {
  // Only built by electron:dev. Never register the shared Electron bundle ID.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const native: MacWebAuth = require(path.join(app.getAppPath(), 'native/build/Release/dev_web_auth.node'));
  native.start(url, (callback) => {
    if (loginAttempts.current !== attempt) return;
    if (callback === null) {
      loginAttempts.cancelCurrent();
      return;
    }
    if (!callback) {
      loginAttempts.rejectIfCurrent(attempt, new AuthAdapterError('temporarily_unavailable'));
      return;
    }
    const parsed = URL.canParse(callback) ? new URL(callback) : null;
    const code = parsed?.searchParams.get('code');
    const state = parsed?.searchParams.get('state');
    if (!parsed || parsed.protocol !== 'zerone:' || parsed.host !== 'auth' ||
        parsed.pathname !== '/callback' || parsed.username || parsed.password ||
        !code || !state || state !== attempt.state) {
      loginAttempts.rejectIfCurrent(attempt, new AuthAdapterError('protocol_error'));
      return;
    }
    resolveOAuthCallback(code, state);
  });
  attempt.onFinish = () => native.cancel();
}

export async function performOAuthLogin(): Promise<AuthResponse | null> {
  const { attempt, created } = loginAttempts.start();
  if (!created) return attempt.promise;

  try {
    const loginUrl = getLoginWindowUrl();
    const prepared = await prepareOAuthAuthorization(loginUrl);
    if (!loginAttempts.bindState(attempt, prepared.state)) {
      return await attempt.promise;
    }

    const timer = setTimeout(() => {
      console.log('[auth-window] Login timed out after', LOGIN_TIMEOUT_MS / 1000, 'seconds');
      loginAttempts.rejectIfCurrent(attempt, new AuthAdapterError('temporarily_unavailable'));
    }, LOGIN_TIMEOUT_MS);
    loginAttempts.setTimer(attempt, timer);

    if (usesMacDevWebAuth()) {
      startMacDevLogin(attempt, prepared.authorizationUrl);
    } else {
      shell.openExternal(prepared.authorizationUrl).catch((err) => {
        loginAttempts.rejectIfCurrent(attempt, new AuthAdapterError('temporarily_unavailable', { cause: err }));
      });
    }
  } catch (err) {
    loginAttempts.rejectIfCurrent(attempt, err);
  }

  try {
    return await attempt.promise;
  } catch (err) {
    console.error('[auth-window] performOAuthLogin error:', err);
    if (err instanceof AuthAdapterError) throw err;
    throw new AuthAdapterError('temporarily_unavailable', { cause: err });
  }
}

export function cancelLogin(): void {
  loginAttempts.cancelCurrent();
  console.log('[auth-window] Login cancelled');
}

export function closeAuthWindowIfOpen(): void {
  cancelLogin();
}
