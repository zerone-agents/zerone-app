/**
 * Authentication window module.
 * Creates and manages the OAuth login window with response interception.
 */

import { BrowserWindow, shell } from 'electron';
import path from 'path';
import { getBackendUrl, getTenant, getAuthConfig } from './config';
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
      avatar?: string;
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
        avatar: d.user.avatar,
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

async function extractAuthResult(win: BrowserWindow): Promise<AuthResponse | null> {
  try {
    const result = await win.webContents.executeJavaScript(
      `(function() {
        if (window.__AUTH_RESULT__) return window.__AUTH_RESULT__;
        return null;
      })()`
    );

    console.log('[auth-window] extractAuthResult:', result);

    if (!result) {
      console.error('[auth-window] No __AUTH_RESULT__ found');
      return null;
    }

    if (!result.success || !result.data) {
      console.error('[auth-window] Auth failed:', result.error);
      return { success: false, data: null };
    }

    const d = result.data;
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
          avatar: d.user.avatar,
          roles: [],
          permissions: [],
        },
      },
    };
  } catch (err) {
    console.error('[auth-window] Failed to extract auth result:', err);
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
    const config = getAuthConfig();
    
    console.log('[will-navigate] URL:', url);
    console.log('[will-navigate] backendUrl:', backendUrl);
    
    try {
      const backendHostname = new URL(backendUrl).hostname;
      const urlHostname = new URL(url).hostname;
      
      const allowedDomains = [backendHostname, ...config.oauthDomains];
      console.log('[will-navigate] allowedDomains:', allowedDomains);
      console.log('[will-navigate] urlHostname:', urlHostname);
      
      const isAllowed = allowedDomains.some(domain =>
        urlHostname === domain || urlHostname.endsWith('.' + domain)
      );
      console.log('[will-navigate] isAllowed:', isAllowed);
      
      if (!isAllowed && !url.startsWith('about:')) {
        console.log('[will-navigate] BLOCKED - opening in system browser');
        event.preventDefault();
        shell.openExternal(url);
      } else {
        console.log('[will-navigate] ALLOWED - navigating in Electron');
      }
    } catch (err) {
      console.error('[will-navigate] URL parse error:', err);
    }
  });

  authWindow.webContents.setWindowOpenHandler(({ url }) => {
    const backendUrl = getBackendUrl();
    
    console.log('[setWindowOpenHandler] URL:', url);
    console.log('[setWindowOpenHandler] backendUrl:', backendUrl);
    console.log('[setWindowOpenHandler] startsWith backendUrl:', url.startsWith(backendUrl));
    
    if (!url.startsWith(backendUrl)) {
      console.log('[setWindowOpenHandler] BLOCKED - opening in system browser');
      shell.openExternal(url);
      return { action: 'deny' };
    }
    console.log('[setWindowOpenHandler] ALLOWED - opening in Electron');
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

    const doResolve = (result: AuthResponse | null) => {
      if (resolved) return;
      resolved = true;
      if (result) {
        win.hide();
      }
      closeAuthWindow();
      resolve(result);
    };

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

    // Listen for navigation to callback URL
    win.webContents.on('did-finish-load', async () => {
      if (resolved) return;

      const url = win.webContents.getURL();
      if (isCallbackUrl(url)) {
        console.log('[auth-window] Callback URL detected, extracting auth result...');
        win.hide();
        const authResponse = await extractAuthResult(win);
        console.log('[auth-window] Auth response:', authResponse ? 'success' : 'failed');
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
