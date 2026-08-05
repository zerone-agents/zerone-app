'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { UserInfo } from '@/types';
import { SpinnerGap } from '@/components/ui/icon';
import { AuthRequiredState } from '@/components/chat/AuthRequiredState';
import { startAgentUpdater, stopAgentUpdater } from '@/lib/remote-agents';
import { syncProviderCatalogRemotely } from '@/lib/provider-catalog-client';
import { initializeAuthenticatedProviderCatalog } from '@/lib/authenticated-provider-startup';

interface AuthGuardProps {
  children: React.ReactNode;
}

export function AuthGuard({ children }: AuthGuardProps) {
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [checking, setChecking] = useState(true);
  const [userInfo, setUserInfo] = useState<UserInfo | null>(null);
  const syncedProviderCatalogUserId = useRef<string | null>(null);

  const checkAuth = async () => {
    if (!window.electronAPI?.auth?.getUserInfo) {
      setUserInfo(null);
      setChecking(false);
      return;
    }

    try {
      const { user, providerCatalogSynced } = await initializeAuthenticatedProviderCatalog({
        getUserInfo: window.electronAPI.auth.getUserInfo,
        syncProviderCatalog: async (authenticatedUser) => {
          if (syncedProviderCatalogUserId.current === authenticatedUser.id) return true;
          return syncProviderCatalogRemotely('app-startup');
        },
      });
      setUserInfo(user ?? null);
      if (user) {
        if (providerCatalogSynced) syncedProviderCatalogUserId.current = user.id;
        startAgentUpdater();
      } else {
        syncedProviderCatalogUserId.current = null;
        stopAgentUpdater();
      }
    } catch {
      setUserInfo(null);
      stopAgentUpdater();
    }
    setChecking(false);
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;

    let unsubscribe: (() => void) | undefined;

    if (window.electronAPI?.auth?.onInitialized) {
      unsubscribe = window.electronAPI.auth.onInitialized(() => checkAuth());
    }

    // eslint-disable-next-line react-hooks/set-state-in-effect
    checkAuth();

    return () => {
      if (unsubscribe) unsubscribe();
      stopAgentUpdater();
    };
  }, []);

  useEffect(() => {
    const handleAuthChange = () => {
      setChecking(true);
      checkAuth();
    };
    window.addEventListener('auth-status-changed', handleAuthChange);
    return () => window.removeEventListener('auth-status-changed', handleAuthChange);
  }, []);

  if (!mounted) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <SpinnerGap className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!window.electronAPI?.auth) {
    return <>{children}</>;
  }

  if (checking) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <SpinnerGap className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!userInfo) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <AuthRequiredState onLoginSuccess={() => {
          setChecking(true);
          checkAuth();
        }} />
      </div>
    );
  }

  return <>{children}</>;
}
