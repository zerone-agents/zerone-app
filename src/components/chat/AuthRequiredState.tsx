'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { UserCircle, SpinnerGap } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';

interface AuthRequiredStateProps {
  onLoginSuccess: () => void;
}

export function AuthRequiredState({ onLoginSuccess }: AuthRequiredStateProps) {
  const { t } = useTranslation();
  const [loggingIn, setLoggingIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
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
    <div className="flex min-h-screen items-center justify-center p-8 bg-white dark:bg-zinc-900">
      <div className="max-w-sm text-center space-y-4">
        <div className="flex justify-center text-muted-foreground">
          <UserCircle size={48} weight="thin" />
        </div>
        <h3 className="text-sm font-medium">{t('auth.loginRequired')}</h3>
        {error && (
          <p className="text-xs text-status-error">{error}</p>
        )}
        <Button 
          size="sm" 
          onClick={handleLogin} 
          disabled={loggingIn}
          className="pointer-events-auto cursor-pointer"
        >
          {loggingIn ? (
            <><SpinnerGap size={14} className="animate-spin" /> {t('auth.loggingIn')}</>
          ) : (
            t('auth.login')
          )}
        </Button>
      </div>
    </div>
  );
}
