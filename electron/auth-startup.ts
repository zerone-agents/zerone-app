import { Notification } from 'electron';
import * as auth from './auth';
import type { AuthState, LoginCommand } from './auth-types';
import { closeAuthWindowIfOpen } from './auth-window';
import { t } from './i18n';

export async function getUserInfoAfterAuthInitialization<TUser>(
  initialization: Promise<unknown>,
  getUserInfo: () => TUser,
): Promise<TUser> {
  try {
    await initialization;
  } catch {
    // Authentication failures are represented by structured state.
  }
  return getUserInfo();
}

export async function trySilentAuth(): Promise<AuthState> {
  return auth.restoreAuthentication();
}

export async function startLogin(command: LoginCommand): Promise<AuthState> {
  const state = await auth.login(command);
  if (state.status === 'authenticated') {
    showNotification('auth.loginSuccess');
  } else if (state.status === 'signed_out' && state.reason !== 'no_session') {
    showNotification('auth.loginFailed');
  }
  return state;
}

export async function handleLogout(): Promise<void> {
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
