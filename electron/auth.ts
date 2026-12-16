import { safeStorage } from 'electron';
import type { AuthState, LoginCommand, LoginPresentation, UserInfo } from './auth-types';
import type { AuthCoordinator } from './auth-coordinator';
import { createAuthCoordinator } from './auth-coordinator';
import {
  createAuthSessionStore,
  type AuthSessionKeyValueStore,
  type AuthSessionStore,
  type AuthSessionTokens,
} from './auth-session-store';
import { createBuiltinAuthAdapter } from './builtin-auth-adapter';
import { createCasdoorAuthAdapter } from './casdoor-auth-adapter';
import { getDeploymentConfig } from './deployment-config';
import { performOAuthLogin } from './auth-window';

export type { UserInfo } from './auth-types';

let coordinator: AuthCoordinator | null = null;
let sessionStore: AuthSessionStore | null = null;
let initializationPromise: Promise<AuthCoordinator> | null = null;

// TODO(#256): Migrate to async safeStorage APIs before Electron 46 removes the sync APIs.
function protect(value: string): string | null {
  try {
    if (!safeStorage.isEncryptionAvailable()) return value;
    return safeStorage.encryptString(value).toString('base64');
  } catch {
    console.error('[auth] Failed to protect session credentials');
    return null;
  }
}

function unprotect(value: string): string | null {
  try {
    if (!safeStorage.isEncryptionAvailable()) return value;
    return safeStorage.decryptString(Buffer.from(value, 'base64'));
  } catch {
    console.error('[auth] Failed to unprotect session credentials');
    return null;
  }
}

async function createRuntimeCoordinator(): Promise<AuthCoordinator> {
  const deployment = getDeploymentConfig();
  const { default: Store } = await import('electron-store');
  const store = new Store({ name: 'auth' }) as unknown as AuthSessionKeyValueStore;
  sessionStore = createAuthSessionStore({
    store,
    binding: {
      deploymentId: deployment.id,
      configFingerprint: deployment.fingerprint,
    },
    protect,
    unprotect,
  });
  sessionStore.initialize();

  const adapter = deployment.auth.mode === 'builtin'
    ? createBuiltinAuthAdapter({ baseUrl: deployment.auth.baseUrl })
    : createCasdoorAuthAdapter({
        baseUrl: deployment.auth.baseUrl,
        performBrowserLogin: performOAuthLogin,
      });

  coordinator = createAuthCoordinator({
    deployment,
    adapter,
    sessionStore,
  });
  return coordinator;
}

export function initializeAuthCoordinator(): Promise<AuthCoordinator> {
  if (coordinator) return Promise.resolve(coordinator);
  if (!initializationPromise) {
    initializationPromise = createRuntimeCoordinator().finally(() => {
      initializationPromise = null;
    });
  }
  return initializationPromise;
}

export async function restoreAuthentication(): Promise<AuthState> {
  return (await initializeAuthCoordinator()).restoreSession();
}

export async function login(command: LoginCommand): Promise<AuthState> {
  return (await initializeAuthCoordinator()).login(command);
}

export async function logout(): Promise<void> {
  await (await initializeAuthCoordinator()).logout();
}

export async function getLoginPresentation(): Promise<LoginPresentation> {
  return (await initializeAuthCoordinator()).getLoginPresentation();
}

export function getAuthState(): AuthState {
  return coordinator?.getState() ?? { status: 'checking' };
}

export function getUserInfo(): UserInfo | null {
  return coordinator?.getUserInfo() ?? null;
}

export async function getAccessToken(): Promise<string | null> {
  return (await initializeAuthCoordinator()).getAccessToken();
}

export async function loadTokens(): Promise<AuthSessionTokens | null> {
  const activeCoordinator = await initializeAuthCoordinator();
  const accessToken = await activeCoordinator.getAccessToken();
  if (!accessToken) return null;
  return sessionStore?.load() ?? null;
}

export async function refreshAccessToken(): Promise<{ success: boolean; user?: UserInfo }> {
  const activeCoordinator = await initializeAuthCoordinator();
  const state = await activeCoordinator.refreshSession();
  return state.status === 'authenticated'
    ? { success: true, user: state.user }
    : { success: false };
}

export async function subscribeToAuthState(
  listener: (state: AuthState) => void,
): Promise<() => void> {
  return (await initializeAuthCoordinator()).subscribe(listener);
}
