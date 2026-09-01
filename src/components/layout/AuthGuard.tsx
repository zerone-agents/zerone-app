'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AuthState, LoginPresentation } from '@/types';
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
  const [authState, setAuthState] = useState<AuthState>({ status: 'checking' });
  const [presentation, setPresentation] = useState<LoginPresentation | null>(null);
  const [catalogChecking, setCatalogChecking] = useState(false);
  const syncedProviderCatalogUserId = useRef<string | null>(null);
  const syncingProviderCatalogUserId = useRef<string | null>(null);
  const authGeneration = useRef(0);

  const applyAuthState = useCallback((nextState: AuthState) => {
    const generation = ++authGeneration.current;
    setAuthState(nextState);

    if (nextState.status !== 'authenticated') {
      syncedProviderCatalogUserId.current = null;
      syncingProviderCatalogUserId.current = null;
      setCatalogChecking(false);
      stopAgentUpdater();
      return;
    }

    const user = nextState.user;
    if (syncedProviderCatalogUserId.current === user.id) {
      setCatalogChecking(false);
      startAgentUpdater();
      return;
    }
    if (syncingProviderCatalogUserId.current === user.id) return;

    syncingProviderCatalogUserId.current = user.id;
    setCatalogChecking(true);
    void initializeAuthenticatedProviderCatalog({
      getUserInfo: async () => user,
      syncProviderCatalog: async () => syncProviderCatalogRemotely('app-startup'),
    }).then(({ providerCatalogSynced }) => {
      if (authGeneration.current !== generation) return;
      if (providerCatalogSynced) syncedProviderCatalogUserId.current = user.id;
      startAgentUpdater();
    }).catch(() => {
      if (authGeneration.current === generation) stopAgentUpdater();
    }).finally(() => {
      if (authGeneration.current === generation) {
        syncingProviderCatalogUserId.current = null;
        setCatalogChecking(false);
      }
    });
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const auth = window.electronAPI?.auth;
    if (!auth) return;

    let disposed = false;
    const unsubscribe = auth.onStateChanged((nextState) => {
      if (!disposed) applyAuthState(nextState);
    });

    void (async () => {
      try {
        const nextPresentation = await auth.getLoginPresentation();
        const currentState = await auth.getState();
        if (disposed) return;
        setPresentation(nextPresentation);
        applyAuthState(currentState);
      } catch {
        if (!disposed) {
          applyAuthState({ status: 'unavailable', reason: 'auth_server_unavailable' });
        }
      }
    })();

    return () => {
      disposed = true;
      unsubscribe();
      stopAgentUpdater();
    };
  }, [applyAuthState]);

  if (!mounted) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <SpinnerGap className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!window.electronAPI?.auth) return <>{children}</>;

  if (authState.status === 'checking' || catalogChecking || !presentation) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <SpinnerGap className="size-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (authState.status !== 'authenticated') {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <AuthRequiredState
          state={authState}
          presentation={presentation}
          onStateChanged={applyAuthState}
        />
      </div>
    );
  }

  return <>{children}</>;
}
