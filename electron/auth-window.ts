/**
 * Authentication window module.
 * Creates and manages the OAuth login window with response interception.
 */

import { BrowserWindow, shell } from 'electron';
import path from 'path';
import { getBackendUrl, getTenant } from './config';
import type { AuthResponse, UserInfo } from '../src/types';

const LOGIN_WINDOW = {
  MIN_WIDTH: 320,
  MIN_HEIGHT: 400,
  MAX_WIDTH: 1024,
  MAX_HEIGHT: 1024,
  INITIAL_WIDTH: 480,
  INITIAL_HEIGHT: 768,
  PADDING: 20,
};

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


const CALLBACK_PATH = '/auth/callback';

function isCallbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.pathname === CALLBACK_PATH;
  } catch {
    return url.includes(CALLBACK_PATH);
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
    return response;
  } catch (err) {
    console.error('[auth-window] Page text extraction failed:', err);
    return null;
  }
}

export function createAuthWindow(): BrowserWindow {
  authWindow = new BrowserWindow({
    width: LOGIN_WINDOW.INITIAL_WIDTH,
    height: LOGIN_WINDOW.INITIAL_HEIGHT,
    minWidth: LOGIN_WINDOW.MIN_WIDTH,
    minHeight: LOGIN_WINDOW.MIN_HEIGHT,
    frame: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  authWindow.setMenuBarVisibility(false);

  // Open external links in system default browser
  authWindow.webContents.on('will-navigate', (event, url) => {
    const backendUrl = getBackendUrl();
    if (!url.startsWith(backendUrl) && !url.startsWith('about:')) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  authWindow.webContents.setWindowOpenHandler(({ url }) => {
    const backendUrl = getBackendUrl();
    if (!url.startsWith(backendUrl)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  authWindow.on('closed', () => {
    authWindow = null;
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
    console.log('[auth-window] Loading login URL');

    let resolved = false;
    let cdpReady = false;

    const doResolve = (result: AuthResponse | null) => {
      if (resolved) return;
      resolved = true;
      if (result) {
        win.hide();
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
      }).catch((err) => {
        console.error('[auth-window] CDP Network.enable failed:', err);
      });
    } catch (err) {
      console.error('[auth-window] CDP attach failed:', err);
    }

    dbg.on('message', async (_event: any, method: string, params: unknown) => {
      if (resolved || !cdpReady) return;

      if (method === 'Network.responseReceived') {
        const p = params as { response?: { url?: string }; requestId?: string };
        const url = p.response?.url || '';

        if (isCallbackUrl(url)) {
          try {
            const requestId = p.requestId;
            if (!requestId) {
              console.warn('[auth-window] No requestId in response');
              return;
            }

            await new Promise(r => setTimeout(r, 100));
            
            const body = await dbg.sendCommand('Network.getResponseBody', { requestId });
            const backendResponse = JSON.parse(body.body as string) as BackendAuthResponse;
            const response = transformAuthResponse(backendResponse);

            doResolve(response);
          } catch (err) {
            console.error('[auth-window] CDP failed to get response body:', err);
          }
        }
      }
    });

    // Auto-resize window to fit content (login page only, not callback)
    win.webContents.on('did-finish-load', async () => {
      const url = win.webContents.getURL();
      if (!isCallbackUrl(url) && !resolved) {
        try {
          const [contentWidth, contentHeight] = await win.webContents.executeJavaScript(
            `[document.documentElement.scrollWidth, document.documentElement.scrollHeight]`
          );
          
          const newWidth = Math.min(LOGIN_WINDOW.MAX_WIDTH, Math.max(LOGIN_WINDOW.MIN_WIDTH, contentWidth + LOGIN_WINDOW.PADDING * 2));
          const newHeight = Math.min(LOGIN_WINDOW.MAX_HEIGHT, Math.max(LOGIN_WINDOW.MIN_HEIGHT, contentHeight + LOGIN_WINDOW.PADDING * 2));
          
          win.setSize(newWidth, newHeight);
          win.center();
        } catch (err) {
          console.error('[auth-window] Failed to auto-resize:', err);
        }
      }
    });

    // Fallback: Listen for navigation to callback URL
    win.webContents.on('did-finish-load', async () => {
      if (resolved) return;

      const url = win.webContents.getURL();
      if (isCallbackUrl(url)) {
        win.hide();
        await new Promise(r => setTimeout(r, 200));
        const authResponse = await extractFromPageText(win);
        doResolve(authResponse);
      }
    });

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
