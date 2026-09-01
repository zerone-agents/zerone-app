/**
 * Authentication module for browser-based OAuth 2.0 login.
 * Opens the system browser for login, receives the callback via
 * the zerone:// custom protocol scheme.
 */

import { shell } from 'electron';
import { getBackendUrl, getLoginWindowUrl } from './config';
import type { AuthResponse } from '../src/types';
import { AuthAdapterError } from './auth-adapter';

let loginTimeout: ReturnType<typeof setTimeout> | null = null;
let oauthResolve: ((result: AuthResponse | null) => void) | null = null;
let oauthReject: ((error: AuthAdapterError) => void) | null = null;

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const CALLBACK_PATH = '/auth/callback';

function cleanup(): void {
  if (loginTimeout) {
    clearTimeout(loginTimeout);
    loginTimeout = null;
  }
  oauthResolve = null;
  oauthReject = null;
}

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
      throw new AuthAdapterError(response.status >= 500 ? 'temporarily_unavailable' : 'protocol_error');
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
  if (!oauthResolve) {
    console.warn('[auth-window] Received OAuth callback but no pending login');
    return;
  }

  const resolve = oauthResolve;
  const reject = oauthReject;
  oauthResolve = null;
  oauthReject = null;

  if (loginTimeout) {
    clearTimeout(loginTimeout);
    loginTimeout = null;
  }

  console.log('[auth-window] Received code from protocol callback, exchanging for token...');

  (async () => {
    try {
      const authResponse = await exchangeCodeForToken(code, state);
      cleanup();
      console.log('[auth-window] Login successful');
      resolve(authResponse);
    } catch (error) {
      cleanup();
      reject?.(error instanceof AuthAdapterError
        ? error
        : new AuthAdapterError('temporarily_unavailable', { cause: error }));
    }
  })();
}

export async function performOAuthLogin(): Promise<AuthResponse | null> {
  cancelLogin();

  try {
    const loginUrl = getLoginWindowUrl();

    console.log('[auth-window] Opening system browser for login');
    console.log('[auth-window] Callback will be received via zerone:// protocol');

    return await new Promise<AuthResponse | null>((resolve, reject) => {
      oauthResolve = resolve;
      oauthReject = reject;

      loginTimeout = setTimeout(() => {
        console.log('[auth-window] Login timed out after', LOGIN_TIMEOUT_MS / 1000, 'seconds');
        cleanup();
        reject(new AuthAdapterError('temporarily_unavailable'));
      }, LOGIN_TIMEOUT_MS);

      shell.openExternal(loginUrl).catch((err) => {
        console.error('[auth-window] Failed to open browser:', err);
        cleanup();
        reject(new AuthAdapterError('temporarily_unavailable', { cause: err }));
      });
    });
  } catch (err) {
    console.error('[auth-window] performOAuthLogin error:', err);
    cleanup();
    if (err instanceof AuthAdapterError) throw err;
    throw new AuthAdapterError('temporarily_unavailable', { cause: err });
  }
}

export function cancelLogin(): void {
  const resolve = oauthResolve;
  cleanup();
  resolve?.(null);
  console.log('[auth-window] Login cancelled');
}

export function closeAuthWindowIfOpen(): void {
  cancelLogin();
}
