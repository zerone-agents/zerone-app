'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { UserCircle, SpinnerGap } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { isWebMode, login as webLogin } from '@/lib/web-auth';

interface AuthRequiredStateProps {
  onLoginSuccess: () => void;
}

export function AuthRequiredState({ onLoginSuccess }: AuthRequiredStateProps) {
  const { t } = useTranslation();
  const [loggingIn, setLoggingIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
    if (isWebMode) {
      setLoggingIn(true);
      setError(null);
      await webLogin();
      return;
    }
    
    if (!window.electronAPI?.auth?.login) {
      setError(t('auth.connectionFailed'));
      return;
    }
    
    setLoggingIn(true);
    setError(null);
    try {
      const result = await window.electronAPI.auth.login();
      if (result) {
        onLoginSuccess();
      } else {
        setError(t('auth.loginFailed'));
      }
    } catch {
      setError(t('auth.connectionFailed'));
    } finally {
      setLoggingIn(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 p-6 max-w-sm mx-auto w-full">
      <div className="text-center">
        <div className="flex justify-center text-muted-foreground mb-4">
          <UserCircle size={48} weight="thin" />
        </div>
        <h3 className="text-sm font-medium">{t('auth.loginRequired')}</h3>
        {error && (
          <p className="text-xs text-status-error mt-2">{error}</p>
        )}
      </div>
      <Button onClick={handleLogin} className="flex-1" disabled={loggingIn}>
        {loggingIn ? (
          <>
            <SpinnerGap size={14} className="animate-spin" /> {t('auth.loggingIn')}
          </>
        ) : (
          t('auth.login')
        )}
      </Button>
    </div>
  );
}
