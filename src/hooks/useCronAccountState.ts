'use client';

import { useEffect, useMemo, useState } from 'react';
import type { AuthState } from '@/types';
import { getCronAccountKeyFromAuthState } from '@/lib/cron/account-visibility';

interface RawCronAccountState {
  ready: boolean;
  hasAuthBridge: boolean;
  authenticated: boolean;
  accountKey: string | null;
}

export interface CronAccountState extends RawCronAccountState {
  /** Changes whenever the renderer's trusted account identity changes. */
  contextKey: string;
}

const INITIAL_RAW_STATE: RawCronAccountState = {
  ready: false,
  hasAuthBridge: false,
  authenticated: false,
  accountKey: null,
};

/**
 * Tracks Electron's trusted auth identity in the renderer. Mirrors Electron's
 * account key format so requests and local defensive filtering stay aligned
 * with server-side account scoping even while auth sync is in flight.
 */
export function useCronAccountState(): CronAccountState {
  const [raw, setRaw] = useState<RawCronAccountState>(INITIAL_RAW_STATE);

  useEffect(() => {
    let disposed = false;
    const scheduleBrowserContext = () => {
      queueMicrotask(() => {
        if (!disposed) setRaw({ ready: true, hasAuthBridge: false, authenticated: false, accountKey: null });
      });
    };
    if (typeof window === 'undefined') {
      scheduleBrowserContext();
      return () => { disposed = true; };
    }
    const auth = window.electronAPI?.auth;
    if (!auth) {
      scheduleBrowserContext();
      return () => { disposed = true; };
    }

    let eventSeen = false;
    const apply = (next: AuthState) => {
      if (disposed) return;
      setRaw({
        ready: true,
        hasAuthBridge: true,
        authenticated: next.status === 'authenticated',
        accountKey: getCronAccountKeyFromAuthState(next),
      });
    };
    const unsubscribe = auth.onStateChanged((next) => {
      eventSeen = true;
      apply(next);
    });
    void auth.getState().then((current) => {
      // A live state-change event is newer than the initial snapshot request.
      if (!eventSeen) apply(current);
    }).catch(() => {
      if (disposed || eventSeen) return;
      setRaw({ ready: true, hasAuthBridge: true, authenticated: false, accountKey: null });
    });

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, []);

  return useMemo(() => {
    const contextKey = !raw.ready
      ? 'pending'
      : raw.hasAuthBridge
        ? `auth:${raw.authenticated ? '1' : '0'}:${raw.accountKey ?? ''}`
        : 'local';
    return { ...raw, contextKey };
  }, [raw]);
}
