'use client';

import { useEffect, useState } from 'react';
import type { UserInfo } from '@/types';
import { SpinnerGap } from '@/components/ui/icon';
import { AuthRequiredState } from '@/components/chat/AuthRequiredState';

interface AuthGuardProps {
  children: React.ReactNode;
}

export function AuthGuard({ children }: AuthGuardProps) {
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
    let unsubscribe: (() => void) | undefined;

    // Listen for auth initialization event
    if (window.electronAPI?.auth?.onInitialized) {
      unsubscribe = window.electronAPI.auth.onInitialized(() => checkAuth());
    }

    // Initial check
    checkAuth();

    return () => {
      if (unsubscribe) unsubscribe();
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