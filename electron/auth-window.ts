/**
 * Authentication module for browser-based OAuth 2.0 login.
 * Opens the system browser for login, receives the callback via
 * a local temporary HTTP server on a random port.
 */

import http from 'node:http';
import net from 'node:net';
import { shell } from 'electron';
import { getBackendUrl, getLoginWindowUrl } from './config';
import type { AuthResponse } from '../src/types';

let authServer: http.Server | null = null;
let loginTimeout: ReturnType<typeof setTimeout> | null = null;
let currentReject: ((reason?: Error) => void) | null = null;

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const CALLBACK_PATH = '/auth/callback';

function getAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Failed to get port')));
      }
    });
  });
}

function createSuccessHtml(): string {
  const bg = '#0a0a0a';
  const fg = '#e5e5e5';
  const accent = '#22c55e';
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    height: 100vh; display: flex; align-items: center; justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: ${bg}; color: ${fg};
  }
  .container { text-align: center; }
  .icon { font-size: 48px; margin-bottom: 16px; color: ${accent}; }
  h1 { font-size: 20px; font-weight: 600; margin-bottom: 8px; }
  p { font-size: 14px; opacity: 0.6; }
</style>
</head>
<body>
<div class="container">
  <div class="icon">&#10003;</div>
  <h1>Login Successful</h1>
  <p id="countdown">This window will close in 3 seconds...</p>
</div>
<script>
var t = 3;
var el = document.getElementById('countdown');
var iv = setInterval(function(){
  t--;
  if(t > 0){ el.textContent = 'This window will close in ' + t + ' seconds...'; }
  else { clearInterval(iv); el.textContent = 'Closing...'; try { window.close(); } catch(e) {} }
}, 1000);
</script>
</body>
</html>`;
}

function createErrorHtml(message: string): string {
  const bg = '#0a0a0a';
  const fg = '#e5e5e5';
  const accent = '#ef4444';
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    height: 100vh; display: flex; align-items: center; justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: ${bg}; color: ${fg};
  }
  .container { text-align: center; max-width: 400px; padding: 24px; }
  .icon { font-size: 48px; margin-bottom: 16px; color: ${accent}; }
  h1 { font-size: 20px; font-weight: 600; margin-bottom: 8px; }
  p { font-size: 14px; opacity: 0.6; line-height: 1.5; }
</style>
</head>
<body>
<div class="container">
  <div class="icon">&#10007;</div>
  <h1>Login Failed</h1>
  <p>${message}</p>
</div>
</body>
</html>`;
}

function cleanup(): void {
  if (loginTimeout) {
    clearTimeout(loginTimeout);
    loginTimeout = null;
  }
  if (authServer) {
    try {
      authServer.close();
    } catch {
      // already closed
    }
    authServer = null;
  }
  currentReject = null;
}

function respondHtml(res: http.ServerResponse, statusCode: number, html: string): void {
  res.writeHead(statusCode, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

async function exchangeCodeForToken(code: string, state: string): Promise<AuthResponse | null> {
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
      return null;
    }

    const body: unknown = await response.json();

    if (!body || typeof body !== 'object') {
      console.error('[auth-window] Invalid response body');
      return null;
    }

    const data = body as Record<string, unknown>;
    const d = (data.data || data) as Record<string, unknown>;

    if (!d.accessToken && !d.access_token) {
      console.error('[auth-window] No access_token in response:', JSON.stringify(d).slice(0, 200));
      return null;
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
    return null;
  }
}

export async function performOAuthLogin(): Promise<AuthResponse | null> {
  cancelLogin();

  try {
    const port = await getAvailablePort();
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    const loginUrl = getLoginWindowUrl(redirectUri);

    console.log('[auth-window] Login URL:', loginUrl);
    console.log('[auth-window] Callback will redirect to:', redirectUri);

    return await new Promise<AuthResponse | null>((resolve, reject) => {
      currentReject = reject;

      loginTimeout = setTimeout(() => {
        console.log('[auth-window] Login timed out after', LOGIN_TIMEOUT_MS / 1000, 'seconds');
        cleanup();
        resolve(null);
      }, LOGIN_TIMEOUT_MS);

      authServer = http.createServer(async (req, res) => {
        const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);

        if (url.pathname !== CALLBACK_PATH) {
          respondHtml(res, 404, createErrorHtml('Not found'));
          return;
        }

        const code = url.searchParams.get('code');
        const state = url.searchParams.get('state');

        if (!code) {
          console.error('[auth-window] No code parameter in callback');
          respondHtml(res, 400, createErrorHtml('Missing authorization code'));
          cleanup();
          resolve(null);
          return;
        }

        console.log('[auth-window] Received code, exchanging for token...');

        const authResponse = await exchangeCodeForToken(code, state || '');

        if (!authResponse || !authResponse.success || !authResponse.data) {
          console.error('[auth-window] Token exchange returned no valid response');
          respondHtml(res, 500, createErrorHtml('Failed to exchange authorization code'));
          cleanup();
          resolve(null);
          return;
        }

        const username = authResponse.data.user?.username || authResponse.data.user?.display_name || '';
        console.log('[auth-window] Login successful, user:', username);

        respondHtml(res, 200, createSuccessHtml());
        cleanup();
        resolve(authResponse);
      });

      authServer.on('error', (err) => {
        console.error('[auth-window] Server error:', err);
        cleanup();
        resolve(null);
      });

      authServer.listen(port, '127.0.0.1', () => {
        console.log('[auth-window] Temporary server listening on port', port);
        shell.openExternal(loginUrl).catch((err) => {
          console.error('[auth-window] Failed to open browser:', err);
          cleanup();
          resolve(null);
        });
      });
    });
  } catch (err) {
    console.error('[auth-window] performOAuthLogin error:', err);
    cleanup();
    return null;
  }
}

export function cancelLogin(): void {
  if (currentReject) {
    try {
      currentReject(new Error('Login cancelled'));
    } catch {
      // Promise already settled
    }
  }
  cleanup();
  console.log('[auth-window] Login cancelled, server closed');
}

export function closeAuthWindowIfOpen(): void {
  cancelLogin();
}
