/**
 * Authentication window module.
 * Creates and manages the OAuth login window with response interception.
 */

import { BrowserWindow } from 'electron';
import path from 'path';
import { getAuthConfig, getBackendUrl, getTenant } from './config';
import type { AuthResponse, UserInfo } from '../src/types';

interface BackendAuthResponse {
  success: boolean;
  data: {
    accessToken: string;
    refreshToken: string;
    token: string;
    tokenType: string;
    expiresIn: number;
    org_id: string;
    tenant_id: string;
    user: {
      id: string;
      name: string;
      email: string;
    };
  } | null;
}

function transformAuthResponse(backend: BackendAuthResponse): AuthResponse {
  if (!backend.success || !backend.data) {
    return { success: false, data: null };
  }
  
  const d = backend.data;
  return {
    success: true,
    data: {
      access_token: d.accessToken,
      refresh_token: d.refreshToken,
      id_token: d.token,
      token_type: 'Bearer',
      expires_in: d.expiresIn,
      service_endpoint: '',
      user: {
        id: d.user.id,
        username: d.user.name,
        email: d.user.email,
        display_name: d.user.name,
        tenant_id: d.tenant_id,
        org_id: d.org_id,
        roles: [],
        permissions: [],
      },
    },
  };
}

let authWindow: BrowserWindow | null = null;
let authResolve: ((result: AuthResponse | null) => void) | null = null;
let authTimeout: NodeJS.Timeout | null = null;

const CALLBACK_PATH = '/auth/callback';

function isCallbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.pathname === CALLBACK_PATH;
  } catch {
    return url.includes(CALLBACK_PATH);
  }
}

function clearAuthTimeout(): void {
  if (authTimeout) {
    clearTimeout(authTimeout);
    authTimeout = null;
  }
}

function closeAuthWindow(): void {
  if (authWindow) {
    try {
      if (authWindow.webContents.debugger.isAttached()) {
        authWindow.webContents.debugger.detach();
      }
    } catch {
      // Debugger may not be attached
    }
    authWindow.close();
    authWindow = null;
  }
}

async function extractFromPageText(win: BrowserWindow): Promise<AuthResponse | null> {
  try {
    const text = await win.webContents.executeJavaScript(
      `(function() {
        const body = document.body;
        if (!body) return null;
        return body.innerText || body.textContent || null;
      })()`
    );

    if (!text || typeof text !== 'string') {
      return null;
    }

    const trimmed = text.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
      return null;
    }

    const backendResponse = JSON.parse(trimmed) as BackendAuthResponse;
    const response = transformAuthResponse(backendResponse);
    console.log('[auth-window] Page text extracted auth response, success:', response.success);
    return response;
  } catch (err) {
    console.error('[auth-window] Page text extraction failed:', err);
    return null;
  }
}

export function createAuthWindow(): BrowserWindow {
  const config = getAuthConfig();

  authWindow = new BrowserWindow({
    width: config.loginWindowWidth,
    height: config.loginWindowHeight,
    resizable: false,
    frame: false,
    titleBarStyle: 'hidden',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  authWindow.setMenuBarVisibility(false);

  authWindow.on('closed', () => {
    authWindow = null;
    clearAuthTimeout();
    if (authResolve) {
      authResolve(null);
      authResolve = null;
    }
  });

  return authWindow;
}

export async function performOAuthLogin(): Promise<AuthResponse | null> {
  return new Promise((resolve) => {
    authResolve = resolve;

    const win = createAuthWindow();
    const backendUrl = getBackendUrl();
    const tenant = getTenant();
    
    const callbackUrl = `${backendUrl}/auth/callback`;
    const loginUrl = `${backendUrl}/auth/login?redirect_uri=${encodeURIComponent(callbackUrl)}&tenant=${encodeURIComponent(tenant)}`;
    console.log('[auth-window] Loading login URL:', loginUrl);

    let resolved = false;
    let cdpReady = false;

    const doResolve = (result: AuthResponse | null) => {
      if (resolved) return;
      resolved = true;
      clearAuthTimeout();
      if (result) {
        // Hide window immediately to prevent flash of callback page
        win.hide();

        console.log('[auth-window] Auth successful, saving tokens');
      }
      closeAuthWindow();
      resolve(result);
    };

    // Attach CDP immediately before any navigation
    const dbg = win.webContents.debugger;
    try {
      dbg.attach('1.3');
      dbg.sendCommand('Network.enable').then(() => {
        cdpReady = true;
        console.log('[auth-window] CDP attached and Network enabled');
      }).catch((err) => {
        console.error('[auth-window] CDP Network.enable failed:', err);
      });
    } catch (err) {
      console.error('[auth-window] CDP attach failed:', err);
    }

    // Listen for Network.responseReceived via CDP
    dbg.on('message', async (_event: any, method: string, params: unknown) => {
      if (resolved || !cdpReady) return;

      if (method === 'Network.responseReceived') {
        const p = params as { response?: { url?: string }; requestId?: string };
        const url = p.response?.url || '';

        if (isCallbackUrl(url)) {
          console.log('[auth-window] CDP detected callback response:', url);

          try {
            const requestId = p.requestId;
            if (!requestId) {
              console.warn('[auth-window] No requestId in response');
              return;
            }

            // Wait a bit for response body to be available
            await new Promise(r => setTimeout(r, 100));
            
            const body = await dbg.sendCommand('Network.getResponseBody', { requestId });
            console.log('[auth-window] CDP raw response body:', body.body?.substring(0, 100));
            const backendResponse = JSON.parse(body.body as string) as BackendAuthResponse;
            const response = transformAuthResponse(backendResponse);

            console.log('[auth-window] CDP captured auth response, success:', response.success);
            console.log('[auth-window] CDP response data keys:', response.data ? Object.keys(response.data) : 'null');
            doResolve(response);
          } catch (err) {
            console.error('[auth-window] CDP failed to get response body:', err);
          }
        }
      }
    });

    // Fallback: Listen for navigation to callback URL
    win.webContents.on('did-finish-load', async () => {
      if (resolved) return;

      const url = win.webContents.getURL();
      if (isCallbackUrl(url)) {
        console.log('[auth-window] Page loaded at callback URL:', url);
        
        // Hide window immediately
        win.hide();

        // Wait a bit for page content
        await new Promise(r => setTimeout(r, 200));
        
        // Hide window immediately to prevent flash of callback page
        win.hide();

        const authResponse = await extractFromPageText(win);
        doResolve(authResponse);
      }
    });

    // Set overall timeout
    authTimeout = setTimeout(() => {
      console.log('[auth-window] OAuth login timeout');
      doResolve(null);
    }, 180000);

    // Load the login URL
    win.loadURL(loginUrl);
  });
}

export function closeAuthWindowIfOpen(): void {
  closeAuthWindow();
}

export function isAuthWindowOpen(): boolean {
  return authWindow !== null && !authWindow.isDestroyed();
}
