import { Notification } from 'electron';
import * as auth from './auth';
import { performOAuthLogin, closeAuthWindowIfOpen } from './auth-window';
import { t } from './i18n';

export interface AuthStartupResult {
  success: boolean;
  user?: auth.UserInfo;
  reason?: 'network_error' | 'token_expired' | 'no_token' | 'cancelled' | 'failed';
}

export async function getUserInfoAfterAuthInitialization<TUser>(
  initialization: Promise<unknown>,
  getUserInfo: () => TUser,
): Promise<TUser> {
  try {
    await initialization;
  } catch {
    // Authentication initialization failures are represented as a logged-out state.
  }
  return getUserInfo();
}

export async function trySilentAuth(): Promise<AuthStartupResult> {
  const tokens = await auth.loadTokens();

  if (!tokens) {
    return { success: false, reason: 'no_token' };
  }

  const hasNetwork = await auth.checkNetworkConnectivity();

  if (!hasNetwork) {
    console.error('[auth] Network connectivity failed');
    showNotification('auth.networkError');
    return { success: false, reason: 'network_error' };
  }

  if (!(await auth.isTokenExpired())) {
    const validationResult = await auth.validateToken();
    if (validationResult.valid && validationResult.user) {
      auth.setCachedUserInfo(validationResult.user);
      return { success: true, user: validationResult.user };
    }
  }

  if (await auth.isTokenExpired()) {
    const refreshResult = await auth.refreshAccessToken();
    if (refreshResult.success) {
      if (refreshResult.user) {
        auth.setCachedUserInfo(refreshResult.user);
        return { success: true, user: refreshResult.user };
      }

      const validationResult = await auth.validateToken();
      if (validationResult.valid && validationResult.user) {
        auth.setCachedUserInfo(validationResult.user);
        return { success: true, user: validationResult.user };
      }
    }
    console.warn('[auth] Token refresh failed');
    showNotification('auth.tokenExpired');
    return { success: false, reason: 'token_expired' };
  }

  console.warn('[auth] Token validation failed');
  return { success: false, reason: 'no_token' };
}

export async function startLogin(): Promise<AuthStartupResult> {
  console.log('[auth] Starting interactive login...');

  const authResponse = await performOAuthLogin();

  if (!authResponse || !authResponse.success || !authResponse.data) {
    console.error('[auth] Login failed or cancelled');
    const reason = authResponse === null ? 'cancelled' : 'failed';
    showNotification(reason === 'cancelled' ? 'auth.loginCancelled' : 'auth.loginFailed');
    return { success: false, reason };
  }

  console.log('[auth] Login successful, user:', authResponse.data.user.username);
  if (!(await auth.saveTokens(authResponse.data))) {
    console.error('[auth] Login tokens could not be saved');
    showNotification('auth.loginFailed');
    return { success: false, reason: 'failed' };
  }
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
    new Notification({ title: 'Zerone', body: t(key as never) }).show();
  } catch {
    console.error('[auth] Failed to show notification');
  }
}
