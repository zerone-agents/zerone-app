import type { AuthState } from './auth-types';
import type { SyncConfig } from '../src/lib/sync/sync-engine';

/** Token refresh can yield to logout/login. Never combine old credentials with a new user. */
export async function captureSyncConfig(dependencies: {
  getState(): AuthState;
  getToken(): Promise<string | null>;
  apiUrl: string;
  resolve(token: string, apiUrl: string, user: { id: string; tenant_id: string }): SyncConfig | null;
}): Promise<SyncConfig | null> {
  const before = dependencies.getState();
  if (before.status !== 'authenticated') return null;
  const token = await dependencies.getToken();
  const after = dependencies.getState();
  if (!token || after.status !== 'authenticated' || before.user.id !== after.user.id || before.user.tenant_id !== after.user.tenant_id) return null;
  return dependencies.resolve(token, dependencies.apiUrl, after.user);
}
