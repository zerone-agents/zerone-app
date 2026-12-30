'use client';

import { useEffect, useMemo, useState } from 'react';
import type { AuthAccountSyncSettled, AuthAccountSyncStateSnapshot, AuthState } from '@/types';
import { getCronAccountKeyFromAuthState } from '@/lib/cron/account-visibility';

interface RawCronAccountState {
  ready: boolean;
  hasAuthBridge: boolean;
  authenticated: boolean;
  accountKey: string | null;
  /** Monotonic generation bumped on every trusted auth identity change. */
  identityGeneration: number;
  syncRevision: number;
  syncVerified: boolean;
  syncAccountKey: string | null;
  /** Identity generation whose own post-switch sync receipt verified it. */
  syncConfirmedGeneration: number | null;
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
  identityGeneration: 0,
  syncRevision: 0,
  syncVerified: false,
  syncAccountKey: null,
  syncConfirmedGeneration: null,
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
    let authEventVersion = 0;

    const applyAuth = (next: AuthState) => {
      if (disposed) return;
      setRaw((prev) => {
        const authenticated = next.status === 'authenticated';
        const accountKey = getCronAccountKeyFromAuthState(next);
        const identityChanged = !prev.ready
          || !prev.hasAuthBridge
          || prev.authenticated !== authenticated
          || prev.accountKey !== accountKey;
        return {
          ...prev,
          ready: true,
          hasAuthBridge: true,
          authenticated,
          accountKey,
          identityGeneration: identityChanged
            ? prev.identityGeneration + 1
            : prev.identityGeneration,
          syncConfirmedGeneration: identityChanged ? null : prev.syncConfirmedGeneration,
        };
      });
    };

    const applySync = (notice: AuthAccountSyncSettled) => {
      if (disposed) return;
      setRaw((prev) => {
        if (notice.revision < prev.syncRevision) return prev;
        const verified = notice.verified === true;
        const isNewReceipt = notice.revision > prev.syncRevision;
        const matchesIdentity = verified
          && prev.ready
          && prev.hasAuthBridge
          && prev.identityGeneration > 0
          && (!prev.authenticated || notice.accountKey !== null)
          && notice.accountKey === prev.accountKey;
        let syncConfirmedGeneration = prev.syncConfirmedGeneration;
        if (isNewReceipt && matchesIdentity) {
          syncConfirmedGeneration = prev.identityGeneration;
        } else if (!verified || notice.accountKey !== prev.accountKey) {
          syncConfirmedGeneration = null;
        }
        return {
          ...prev,
          ready: true,
          hasAuthBridge: true,
          syncRevision: notice.revision,
          syncVerified: verified,
          syncAccountKey: notice.accountKey,
          syncConfirmedGeneration,
        };
      });
    };

    const unsubscribe = auth.onStateChanged((next) => {
      stateEventSeen = true;
      authEventVersion += 1;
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
      const authEventVersionAtStart = authEventVersion;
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
        if (stateEventSeen || authEventVersion !== authEventVersionAtStart) {
          return prev;
        }
        let next = prev;
        if (current) {
          const authenticated = current.status === 'authenticated';
          const accountKey = getCronAccountKeyFromAuthState(current);
          const identityChanged = !next.ready
            || !next.hasAuthBridge
            || next.authenticated !== authenticated
            || next.accountKey !== accountKey;
          const identityGeneration = identityChanged
            ? next.identityGeneration + 1
            : next.identityGeneration;
          const canAdoptObservedSync = identityChanged
            && syncEventSeen
            && next.syncRevision > 0
            && next.syncVerified
            && next.syncAccountKey === accountKey
            && (!authenticated || accountKey !== null);
          next = {
            ...next,
            ready: true,
            hasAuthBridge: true,
            authenticated,
            accountKey,
            identityGeneration,
            syncConfirmedGeneration: identityChanged
              ? (canAdoptObservedSync ? identityGeneration : null)
              : next.syncConfirmedGeneration,
          };
        }
        if (!syncEventSeen && syncSnapshot) {
          const latest = syncSnapshot.latest;
          const snapshotIsCurrentRequest = typeof syncSnapshot.latestRequestSeq === 'number'
            && latest !== null
            && latest.requestSeq === syncSnapshot.latestRequestSeq
            && latest.revision === syncSnapshot.revision;
          if (snapshotIsCurrentRequest && latest && latest.revision >= next.syncRevision) {
            const verified = latest.verified === true;
            const matchesIdentity = verified
              && next.ready
              && next.hasAuthBridge
              && next.identityGeneration > 0
              && (!next.authenticated || latest.accountKey !== null)
              && latest.accountKey === next.accountKey;
            next = {
              ...next,
              ready: true,
              hasAuthBridge: true,
              syncRevision: latest.revision,
              syncVerified: verified,
              syncAccountKey: latest.accountKey,
              syncConfirmedGeneration: matchesIdentity
                ? next.identityGeneration
                : null,
            };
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
        ? `auth:${raw.identityGeneration}:${raw.authenticated ? '1' : '0'}:${raw.accountKey ?? ''}`
        : 'local';
    const syncMatchesAccount = raw.hasAuthBridge
      && raw.identityGeneration > 0
      && raw.syncConfirmedGeneration === raw.identityGeneration
      && raw.syncVerified
      && raw.syncAccountKey === raw.accountKey
      && (!raw.authenticated || raw.accountKey !== null);
    return {
      ...raw,
      contextKey,
      syncSettled: raw.hasAuthBridge ? syncMatchesAccount : raw.syncRevision > 0,
      syncMatchesAccount,
    };
  }, [raw]);
}
