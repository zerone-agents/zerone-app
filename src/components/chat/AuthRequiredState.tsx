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

  const handleLogin = async () => {
    setLoggingIn(true);
    try {
      const result = await window.electronAPI?.auth?.login?.();
      if (result) {
        onLoginSuccess();
      }
    } catch {
    } finally {
      setLoggingIn(false);
    }
  };

  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div className="max-w-sm text-center space-y-4">
        <div className="flex justify-center text-muted-foreground">
          <UserCircle size={48} weight="thin" />
        </div>
        <h3 className="text-sm font-medium">{t('auth.loginRequired')}</h3>
        <Button size="sm" onClick={handleLogin} disabled={loggingIn}>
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
