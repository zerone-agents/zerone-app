'use client';

import { FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { UserCircle, SpinnerGap } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import type { AuthState, LoginPresentation } from '@/types';

interface AuthRequiredStateProps {
  state: AuthState;
  presentation: LoginPresentation;
  onStateChanged: (state: AuthState) => void;
}

export function AuthRequiredState({
  state,
  presentation,
  onStateChanged,
}: AuthRequiredStateProps) {
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const stateError = state.status === 'signed_out'
    ? {
        invalid_credentials: t('auth.invalidCredentials'),
        login_rate_limited: t('auth.rateLimited'),
        auth_protocol_error: t('auth.protocolError'),
        session_expired: t('auth.tokenExpired'),
        no_session: null,
      }[state.reason]
    : null;

  const submitLogin = async (event?: FormEvent) => {
    event?.preventDefault();
    const auth = window.electronAPI?.auth;
    if (!auth?.login) {
      setLocalError(t('auth.connectionFailed'));
      return;
    }
    if (presentation.kind === 'password' && (!username.trim() || !password)) {
      setLocalError(t('auth.credentialsRequired'));
      return;
    }

    setLoggingIn(true);
    setLocalError(null);
    try {
      const result = presentation.kind === 'password'
        ? await auth.login({ kind: 'password', username, password })
        : await auth.login({ kind: 'browser' });
      onStateChanged(result);
    } catch {
      setLocalError(t('auth.connectionFailed'));
    } finally {
      setPassword('');
      setLoggingIn(false);
    }
  };

  const retryDiscovery = async () => {
    const auth = window.electronAPI?.auth;
    if (!auth) return;
    setLoggingIn(true);
    setLocalError(null);
    try {
      await auth.getLoginPresentation();
      onStateChanged(await auth.getState());
    } catch {
      setLocalError(t('auth.connectionFailed'));
    } finally {
      setLoggingIn(false);
    }
  };

  if (state.status === 'checking') {
    return <SpinnerGap className="size-8 animate-spin text-muted-foreground" />;
  }

  const description = state.status === 'uninitialized'
    ? t('auth.uninitialized')
    : state.status === 'unavailable'
      ? t('auth.unavailable')
      : state.status === 'misconfigured'
        ? state.reason === 'auth_mode_mismatch'
          ? t('auth.modeMismatch')
          : state.reason === 'deployment_binding_failed'
            ? t('auth.bindingFailed')
            : t('auth.deploymentConfigInvalid')
        : null;

  return (
    <div className="flex w-full max-w-sm flex-col gap-4 p-6 mx-auto">
      <div className="text-center">
        <div className="mb-4 flex justify-center text-muted-foreground">
          <UserCircle size={48} weight="thin" />
        </div>
        <h3 className="text-sm font-medium">{t('auth.loginRequired')}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{presentation.deploymentName}</p>
        {(localError || stateError) && (
          <p className="mt-2 text-xs text-status-error">{localError || stateError}</p>
        )}
        {description && (
          <p className="mt-2 text-xs text-muted-foreground">{description}</p>
        )}
      </div>

      {state.status === 'uninitialized' && (
        <div className="flex gap-2">
          <Button className="flex-1" onClick={() => window.electronAPI?.auth?.openSetup()}>
            {t('auth.openSetup')}
          </Button>
          <Button variant="outline" onClick={retryDiscovery} disabled={loggingIn}>
            {t('auth.retry')}
          </Button>
        </div>
      )}

      {state.status === 'unavailable' && (
        <Button onClick={retryDiscovery} disabled={loggingIn}>
          {loggingIn ? <SpinnerGap size={14} className="animate-spin" /> : t('auth.retry')}
        </Button>
      )}

      {state.status === 'signed_out' && presentation.kind === 'password' && (
        <form className="flex flex-col gap-3" onSubmit={submitLogin}>
          <div className="grid gap-1.5">
            <Label htmlFor="auth-username">{t('auth.username')}</Label>
            <Input
              id="auth-username"
              autoComplete="username"
              value={username}
              maxLength={32}
              disabled={loggingIn}
              placeholder={t('auth.usernamePlaceholder')}
              onChange={(event) => setUsername(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="auth-password">{t('auth.password')}</Label>
            <Input
              id="auth-password"
              type="password"
              autoComplete="current-password"
              value={password}
              maxLength={4096}
              disabled={loggingIn}
              placeholder={t('auth.passwordPlaceholder')}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={loggingIn}>
            {loggingIn ? (
              <><SpinnerGap size={14} className="animate-spin" /> {t('auth.loggingIn')}</>
            ) : t('auth.login')}
          </Button>
        </form>
      )}

      {state.status === 'signed_out' && presentation.kind === 'browser' && (
        <Button onClick={() => void submitLogin()} disabled={loggingIn}>
          {loggingIn ? (
            <><SpinnerGap size={14} className="animate-spin" /> {t('auth.loggingIn')}</>
          ) : t('auth.openBrowser')}
        </Button>
      )}
    </div>
  );
}
