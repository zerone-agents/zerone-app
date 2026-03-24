/**
 * Authentication window module.
 * Creates and manages the OAuth login window with response interception.
 */

import { BrowserWindow } from 'electron';
import path from 'path';
import { getAuthConfig, getBackendUrl, getTenant } from './config';
import type { AuthResponse } from '../src/types';

let authWindow: BrowserWindow | null = null;
let authResolve: ((result: AuthResponse | null) => void) | null = null;
let authTimeout: NodeJS.Timeout | null = null;

const CALLBACK_PATH = '/auth/callback';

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

async function interceptWithCDP(win: BrowserWindow): Promise<AuthResponse | null> {
  const dbg = win.webContents.debugger;

  try {
    dbg.attach('1.3');
    await dbg.sendCommand('Network.enable');
    console.log('[auth-window] CDP attached and Network enabled');
  } catch (err) {
    console.error('[auth-window] CDP attach failed:', err);
    return null;
  }

  return new Promise((resolve) => {
    let resolved = false;
    let timeoutId: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      try {
        if (dbg.isAttached()) {
          dbg.detach();
        }
      } catch {
        // Ignore
      }
    };

    dbg.on('message', async (_event: string, method: string, params: unknown) => {
      if (resolved) return;

      if (method === 'Network.responseReceived') {
        const p = params as { response?: { url?: string }; requestId?: string };
        const url = p.response?.url || '';

        if (url.includes(CALLBACK_PATH)) {
          console.log('[auth-window] CDP detected callback response:', url);
          resolved = true;

          try {
            const requestId = p.requestId;
            if (!requestId) {
              console.warn('[auth-window] No requestId in response');
              cleanup();
              resolve(null);
              return;
            }

            const body = await dbg.sendCommand('Network.getResponseBody', { requestId });
            const response = JSON.parse(body.body as string) as AuthResponse;

            console.log('[auth-window] CDP captured auth response, success:', response.success);
            cleanup();
            resolve(response);
          } catch (err) {
            console.error('[auth-window] CDP failed to get response body:', err);
            cleanup();
            resolve(null);
          }
        }
      }
    });

    win.on('closed', () => {
      resolved = true;
      cleanup();
      resolve(null);
    });

    timeoutId = setTimeout(() => {
      if (!resolved) {
        console.log('[auth-window] CDP interception timeout');
        resolved = true;
        cleanup();
        resolve(null);
      }
    }, 120000);
  });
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

    const response = JSON.parse(trimmed) as AuthResponse;
    console.log('[auth-window] Page text extracted auth response, success:', response.success);
    return response;
  } catch (err) {
    console.error('[auth-window] Page text extraction failed:', err);
    return null;
  }
}

async function captureAuthResponse(win: BrowserWindow): Promise<AuthResponse | null> {
  // Try CDP first
  const cdpResult = await interceptWithCDP(win);
  if (cdpResult) {
    return cdpResult;
  }

  // Fallback to page text extraction
  console.log('[auth-window] CDP failed or unavailable, falling back to page text extraction');
  return extractFromPageText(win);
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
    
    // Use full URL for redirect_uri so backend can redirect back correctly
    const callbackUrl = `${backendUrl}/auth/callback`;
    const loginUrl = `${backendUrl}/auth/login?redirect_uri=${encodeURIComponent(callbackUrl)}&tenant=${encodeURIComponent(tenant)}`;
    console.log('[auth-window] Loading login URL:', loginUrl);

    let callbackDetected = false;

    // Method 1: Intercept via CDP (started in captureAuthResponse)
    // Method 2: Listen for navigation to callback URL
    win.webContents.on('did-navigate', async (_event: Electron.Event, url: string) => {
      if (callbackDetected) return;

      if (url.includes(CALLBACK_PATH)) {
        callbackDetected = true;
        console.log('[auth-window] Navigated to callback URL:', url);
        clearAuthTimeout();

        // Hide window immediately to prevent flash of callback page
        win.hide();

        const authResponse = await captureAuthResponse(win);

        if (authResponse) {
          closeAuthWindow();
          resolve(authResponse);
        } else {
          // Wait for page load and try text extraction
          win.webContents.once('did-finish-load', async () => {
            const fallbackResponse = await extractFromPageText(win);
            closeAuthWindow();
            resolve(fallbackResponse);
          });
        }
      }
    });

    // Method 3: Check URL on page load finish
    win.webContents.on('did-finish-load', async () => {
      if (callbackDetected) return;

      const url = win.webContents.getURL();
      if (url.includes(CALLBACK_PATH)) {
        callbackDetected = true;
        console.log('[auth-window] Page loaded at callback URL:', url);
        clearAuthTimeout();

        // Hide window immediately to prevent flash of callback page
        win.hide();

        const authResponse = await extractFromPageText(win);
        closeAuthWindow();
        resolve(authResponse);
      }
    });

    // Set overall timeout
    authTimeout = setTimeout(() => {
      console.log('[auth-window] OAuth login timeout');
      closeAuthWindow();
      resolve(null);
    }, 180000); // 3 minutes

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
