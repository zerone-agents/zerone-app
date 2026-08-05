import type { UserInfo } from '@/types';

interface AuthenticatedProviderStartupDependencies {
  getUserInfo: () => Promise<UserInfo | null>;
  syncProviderCatalog: (user: UserInfo) => Promise<boolean>;
}

export interface AuthenticatedProviderStartupResult {
  user: UserInfo | null;
  providerCatalogSynced: boolean;
}

export async function initializeAuthenticatedProviderCatalog(
  dependencies: AuthenticatedProviderStartupDependencies,
): Promise<AuthenticatedProviderStartupResult> {
  const user = await dependencies.getUserInfo();
  if (!user) return { user: null, providerCatalogSynced: false };

  let providerCatalogSynced = false;
  try {
    providerCatalogSynced = await dependencies.syncProviderCatalog(user);
  } catch {
    // Authentication remains usable offline; the existing local catalog is preserved.
  }
  return { user, providerCatalogSynced };
}
