'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { UserInfo } from '@/types';
import { SpinnerGap } from '@/components/ui/icon';
import { AuthRequiredState } from '@/components/chat/AuthRequiredState';
import { startAgentUpdater, stopAgentUpdater } from '@/lib/remote-agents';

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

  const checkAuth = async () => {
    if (!window.electronAPI?.auth?.getUserInfo) {
      setUserInfo(null);
      setChecking(false);
      return;
    }

    try {
      const user = await window.electronAPI.auth.getUserInfo();
      setUserInfo(user ?? null);
      if (user) {
        startAgentUpdater();
      } else {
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
