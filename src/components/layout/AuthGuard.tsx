'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import type { UserInfo } from '@/types';
import { SpinnerGap } from '@/components/ui/icon';
import { AuthRequiredState } from '@/components/chat/AuthRequiredState';
import { isWebMode } from '@/lib/web-auth';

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
    } catch {
      setUserInfo(null);
    }
    setChecking(false);
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isWebMode) return;

    const url = new URL(window.location.href);
    const encodedTokens = url.searchParams.get('auth_tokens');

    if (encodedTokens) {
      localStorage.setItem('web_auth_tokens', encodedTokens);
      url.searchParams.delete('auth_tokens');
      window.history.replaceState({}, '', url.toString());
    }

    let unsubscribe: (() => void) | undefined;

    if (window.electronAPI?.auth?.onInitialized) {
      unsubscribe = window.electronAPI.auth.onInitialized(() => checkAuth());
    }

    // eslint-disable-next-line react-hooks/set-state-in-effect
    checkAuth();

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (isWebMode) return;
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

  if (isWebMode) {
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