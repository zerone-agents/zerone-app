'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type { AuthState, LoginPresentation } from '@/types';
import { SpinnerGap } from '@/components/ui/icon';
import { AuthRequiredState } from '@/components/chat/AuthRequiredState';
import { startAgentUpdater, stopAgentUpdater } from '@/lib/remote-agents';
import { syncProviderCatalogRemotely } from '@/lib/provider-catalog-client';
import { initializeAuthenticatedProviderCatalog } from '@/lib/authenticated-provider-startup';
import { AuthCatalogSyncGate } from '@/lib/auth-catalog-sync-gate';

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
  const catalogSyncGate = useRef(new AuthCatalogSyncGate());

  const applyAuthState = useCallback((nextState: AuthState) => {
    setAuthState(nextState);
    const decision = catalogSyncGate.current.apply(nextState);

    if (decision.kind === 'stop') {
      setCatalogChecking(false);
      stopAgentUpdater();
      return;
    }
    if (decision.kind === 'ready') {
      setCatalogChecking(false);
      startAgentUpdater();
      return;
    }
    if (decision.kind === 'ignore' || nextState.status !== 'authenticated') return;

    const user = nextState.user;
    setCatalogChecking(true);
    void initializeAuthenticatedProviderCatalog({
      getUserInfo: async () => user,
      syncProviderCatalog: async () => syncProviderCatalogRemotely('app-startup'),
    }).then(({ providerCatalogSynced }) => {
      if (!catalogSyncGate.current.complete(
        decision.userId,
        decision.generation,
        providerCatalogSynced,
      )) return;
      startAgentUpdater();
      setCatalogChecking(false);
    }).catch(() => {
      if (!catalogSyncGate.current.complete(decision.userId, decision.generation, false)) return;
      stopAgentUpdater();
      setCatalogChecking(false);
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
      <div
        data-auth-login-surface
        className="min-h-screen bg-background flex items-center justify-center"
        style={{ WebkitAppRegion: 'drag' } as CSSProperties}
      >
        <AuthRequiredState
          state={authState}
          presentation={presentation}
        />
      </div>
    );
  }

  return <>{children}</>;
}
