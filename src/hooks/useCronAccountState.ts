'use client';

import { useEffect, useMemo, useState } from 'react';
import type { AuthAccountSyncSettled, AuthAccountSyncStateSnapshot, AuthState } from '@/types';
import { getCronAccountKeyFromAuthState } from '@/lib/cron/account-visibility';

interface RawCronAccountState {
  ready: boolean;
  hasAuthBridge: boolean;
  authenticated: boolean;
  accountKey: string | null;
  syncRevision: number;
  syncVerified: boolean;
  syncAccountKey: string | null;
}

export interface CronAccountState extends RawCronAccountState {
  /** Changes whenever the renderer's full trusted account identity changes. */
  contextKey: string;
  syncSettled: boolean;
  syncMatchesAccount: boolean;
}

const INITIAL_RAW_STATE: RawCronAccountState = {
  ready: false,
  hasAuthBridge: false,
  authenticated: false,
  accountKey: null,
  syncRevision: 0,
  syncVerified: false,
  syncAccountKey: null,
};

/**
 * Tracks Electron's trusted auth identity and account-sync completion in the
 * renderer. Mirrors Electron's account key format so requests and local
 * defensive filtering stay aligned with server-side account scoping.
 */
export function useCronAccountState(): CronAccountState {
  const [raw, setRaw] = useState<RawCronAccountState>(INITIAL_RAW_STATE);

  useEffect(() => {
    let disposed = false;
    const scheduleBrowserContext = () => {
      queueMicrotask(() => {
        if (!disposed) setRaw({ ...INITIAL_RAW_STATE, ready: true });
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

    let stateEventSeen = false;
    let syncEventSeen = false;

    const applyAuth = (next: AuthState) => {
      if (disposed) return;
      setRaw((prev) => ({
        ...prev,
        ready: true,
        hasAuthBridge: true,
        authenticated: next.status === 'authenticated',
        accountKey: getCronAccountKeyFromAuthState(next),
      }));
    };

    const applySync = (notice: AuthAccountSyncSettled) => {
      if (disposed) return;
      setRaw((prev) => {
        if (notice.revision < prev.syncRevision) return prev;
        return {
          ...prev,
          ready: true,
          hasAuthBridge: true,
          syncRevision: notice.revision,
          syncVerified: notice.verified === true,
          syncAccountKey: notice.accountKey,
        };
      });
    };

    const unsubscribe = auth.onStateChanged((next) => {
      stateEventSeen = true;
      applyAuth(next);
    });
    const unsubscribeSync = auth.onAccountSyncSettled?.((notice) => {
      syncEventSeen = true;
      applySync(notice);
    });

    const readSyncState = async (): Promise<AuthAccountSyncStateSnapshot | null> => {
      if (typeof auth.getAccountSyncState !== 'function') return null;
      try {
        return await auth.getAccountSyncState();
      } catch {
        return null;
      }
    };

    void (async () => {
      let current: AuthState | null = null;
      try {
        current = await auth.getState();
      } catch {
        current = { status: 'unavailable', reason: 'auth_server_unavailable' };
      }
      if (disposed) return;
      const syncSnapshot = await readSyncState();
      if (disposed) return;
      setRaw((prev) => {
        let next = prev;
        if (!stateEventSeen && current) {
          next = {
            ...next,
            ready: true,
            hasAuthBridge: true,
            authenticated: current.status === 'authenticated',
            accountKey: getCronAccountKeyFromAuthState(current),
          };
        }
        if (!syncEventSeen && syncSnapshot) {
          if (syncSnapshot.latest && syncSnapshot.latest.revision >= next.syncRevision) {
            next = {
              ...next,
              ready: true,
              hasAuthBridge: true,
              syncRevision: syncSnapshot.latest.revision,
              syncVerified: syncSnapshot.latest.verified === true,
              syncAccountKey: syncSnapshot.latest.accountKey,
            };
          } else if (typeof syncSnapshot.revision === 'number' && syncSnapshot.revision > next.syncRevision) {
            next = { ...next, syncRevision: syncSnapshot.revision };
          }
        }
        return next;
      });
    })();

    return () => {
      disposed = true;
      unsubscribe();
      unsubscribeSync?.();
    };
  }, []);

  return useMemo(() => {
    const contextKey = !raw.ready
      ? 'pending'
      : raw.hasAuthBridge
        ? `auth:${raw.authenticated ? '1' : '0'}:${raw.accountKey ?? ''}`
        : 'local';
    return {
      ...raw,
      contextKey,
      syncSettled: raw.syncRevision > 0,
      syncMatchesAccount: raw.syncRevision > 0
        && raw.syncVerified
        && raw.syncAccountKey === raw.accountKey,
    };
  }, [raw]);
}
