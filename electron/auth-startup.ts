import { Notification } from 'electron';
import * as auth from './auth';
import { performOAuthLogin, closeAuthWindowIfOpen } from './auth-window';
import { t } from './i18n';

export interface AuthStartupResult {
  success: boolean;
  user?: auth.UserInfo;
  reason?: 'network_error' | 'token_expired' | 'no_token' | 'cancelled' | 'failed';
}

export async function trySilentAuth(): Promise<AuthStartupResult> {
  console.log('[auth] Trying silent auth recovery...');

  const hasNetwork = await auth.checkNetworkConnectivity();

  if (!hasNetwork) {
    console.error('[auth] Network connectivity failed');
    showNotification('auth.networkError');
    return { success: false, reason: 'network_error' };
  }

  console.log('[auth] Network OK, checking tokens...');

  const tokens = await auth.loadTokens();

  if (tokens && !(await auth.isTokenExpired())) {
    console.log('[auth] Found tokens, validating...');
    const validationResult = await auth.validateToken();
    if (validationResult.valid && validationResult.user) {
      auth.setCachedUserInfo(validationResult.user);
      console.log('[auth] Token validated, user:', validationResult.user.username);
      return { success: true, user: validationResult.user };
    }
  }

  if (tokens && (await auth.isTokenExpired())) {
    console.log('[auth] Token expired, attempting refresh...');
    const refreshResult = await auth.refreshAccessToken();
    if (refreshResult.success && refreshResult.user) {
      auth.setCachedUserInfo(refreshResult.user);
      console.log('[auth] Token refreshed, user:', refreshResult.user.username);
      return { success: true, user: refreshResult.user };
    }
    console.log('[auth] Token refresh failed');
    showNotification('auth.tokenExpired');
    return { success: false, reason: 'token_expired' };
  }

  console.log('[auth] No tokens found');
  showNotification('auth.noToken');
  return { success: false, reason: 'no_token' };
}

export async function startLogin(): Promise<AuthStartupResult> {
  console.log('[auth] Starting interactive login...');

  const hasNetwork = await auth.checkNetworkConnectivity();

  if (!hasNetwork) {
    showNotification('auth.networkError');
    return { success: false, reason: 'network_error' };
  }

  const authResponse = await performOAuthLogin();

  if (!authResponse || !authResponse.success || !authResponse.data) {
    console.error('[auth] Login failed or cancelled');
    const reason = authResponse === null ? 'cancelled' : 'failed';
    showNotification(reason === 'cancelled' ? 'auth.loginCancelled' : 'auth.loginFailed');
    return { success: false, reason };
  }

  console.log('[auth] Login successful, user:', authResponse.data.user.username);
  await auth.saveTokens(authResponse.data);
  auth.setCachedUserInfo(authResponse.data.user);
  showNotification('auth.loginSuccess');
  return { success: true, user: authResponse.data.user };
}

export async function handleLogout(): Promise<void> {
  console.log('[auth] Logging out...');
  await auth.logout();
  closeAuthWindowIfOpen();
}

function showNotification(key: string): void {
  try {
    new Notification({ title: 'Yi-One', body: t(key as never) }).show();
  } catch {
    console.error('[auth] Failed to show notification');
  }
}
