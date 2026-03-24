/**
 * Authentication startup logic for YiOne.
 * Handles network check, token validation, and login window.
 */

import { app, BrowserWindow, dialog } from 'electron';
import * as auth from './auth';
import { performOAuthLogin, closeAuthWindowIfOpen } from './auth-window';
import { getBackendUrl } from './config';

export interface AuthStartupResult {
  success: boolean;
  user?: auth.UserInfo;
}

export async function ensureAuthenticated(): Promise<AuthStartupResult> {
  console.log('[auth] Checking network connectivity...');
  
  const hasNetwork = await auth.checkNetworkConnectivity();
  
  if (!hasNetwork) {
    console.error('[auth] Network connectivity failed');
    dialog.showErrorBox(
      'YiOne - Connection Failed',
      `Unable to connect to authentication server at ${getBackendUrl()}.\n\nPlease check your network connection and try again.`
    );
    return { success: false };
  }

  console.log('[auth] Network OK, checking tokens...');
  
  const tokens = auth.loadTokens();
  
  if (tokens && !auth.isTokenExpired()) {
    console.log('[auth] Found tokens, validating...');
    const validationResult = await auth.validateToken();
    console.log('[auth] validating result', validationResult)
    if (validationResult.valid && validationResult.user) {
      console.log('[auth] Token validated, user:', validationResult.user.username);
      return { success: true, user: validationResult.user };
    }
  }

  if (tokens && auth.isTokenExpired()) {
    console.log('[auth] Token expired, attempting refresh...');
    const refreshResult = await auth.refreshAccessToken();
    if (refreshResult.success && refreshResult.user) {
      console.log('[auth] Token refreshed, user:', refreshResult.user.username);
      return { success: true, user: refreshResult.user };
    }
  }

  console.log('[auth] No valid tokens, showing login window...');
  
  const authResponse = await performOAuthLogin();
  
  if (!authResponse || !authResponse.success || !authResponse.data) {
    console.error('[auth] Login failed or cancelled');
    dialog.showErrorBox(
      'YiOne - Login Required',
      'Authentication is required to use this application.'
    );
    return { success: false };
  }

  console.log('[auth] Login successful, user:', authResponse.data.user.username);
  auth.saveTokens(authResponse.data);
  
  return { success: true, user: authResponse.data.user };
}

export async function handleLogout(): Promise<void> {
  console.log('[auth] Logging out...');
  await auth.logout();
  closeAuthWindowIfOpen();
}
