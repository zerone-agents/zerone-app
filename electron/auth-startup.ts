/**
 * Authentication startup logic for Yi-One.
 * Handles network check, token validation, and login window.
 */

import { dialog } from 'electron';
import * as auth from './auth';
import { performOAuthLogin, closeAuthWindowIfOpen } from './auth-window';
import { t } from './i18n';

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
      'Yi-One',
      t('auth.connectionFailedDesc')
    );
    return { success: false };
  }

  console.log('[auth] Network OK, checking tokens...');
  
  const tokens = auth.loadTokens();
  
  if (tokens && !auth.isTokenExpired()) {
    console.log('[auth] Found tokens, validating...');
    const validationResult = await auth.validateToken();
    if (validationResult.valid && validationResult.user) {
      auth.setCachedUserInfo(validationResult.user);
      console.log('[auth] Token validated, user:', validationResult.user.username);
      return { success: true, user: validationResult.user };
    }
  }

  if (tokens && auth.isTokenExpired()) {
    console.log('[auth] Token expired, attempting refresh...');
    const refreshResult = await auth.refreshAccessToken();
    if (refreshResult.success && refreshResult.user) {
      auth.setCachedUserInfo(refreshResult.user);
      console.log('[auth] Token refreshed, user:', refreshResult.user.username);
      return { success: true, user: refreshResult.user };
    }
  }

  console.log('[auth] No valid tokens, showing login window...');
  
  const authResponse = await performOAuthLogin();
  if (!authResponse || !authResponse.success || !authResponse.data) {
    console.error('[auth] Login failed or cancelled');
    return { success: false };
  }

  console.log('[auth] Login successful, user:', authResponse.data.user.username);
  auth.saveTokens(authResponse.data);
  auth.setCachedUserInfo(authResponse.data.user);
  
  return { success: true, user: authResponse.data.user };
}

export async function handleLogout(): Promise<void> {
  console.log('[auth] Logging out...');
  await auth.logout();
  closeAuthWindowIfOpen();
}
