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
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    async function checkAuth() {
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
    }

    checkAuth();
  }, [refreshKey]);

  useEffect(() => {
    const handleAuthChange = () => {
      setChecking(true);
      setRefreshKey(k => k + 1);
    };
    window.addEventListener('auth-status-changed', handleAuthChange);
    return () => window.removeEventListener('auth-status-changed', handleAuthChange);
  }, []);

  const refresh = () => {
    setChecking(true);
    setRefreshKey(k => k + 1);
  };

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
        <AuthRequiredState onLoginSuccess={refresh} />
      </div>
    );
  }

  return <>{children}</>;
}