'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { responseHasMatchingCronAccount } from '@/lib/cron/account-visibility';
import { cronClient } from '@/lib/cron-client';
import { useCronAccountState } from '@/hooks/useCronAccountState';

const EMPTY_SET = new Set<string>();

interface LoadedUnread {
  contextKey: string;
  taskIds: Set<string>;
}

export function useCronUnread() {
  const account = useCronAccountState();
  const [loaded, setLoaded] = useState<LoadedUnread | null>(null);
  const contextRef = useRef(account);
  const previousRequestKeyRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);

  const reload = useCallback(async () => {
    const snapshot = contextRef.current;
    if (!snapshot.ready) return;
    if (snapshot.hasAuthBridge && !snapshot.authenticated) {
      requestSeqRef.current += 1;
      setLoaded(null);
      return;
    }
    const seq = ++requestSeqRef.current;
    const response = await fetch('/api/cron/executions?unread=true', {
      cache: snapshot.hasAuthBridge ? 'no-store' : undefined,
    });
    if (seq !== requestSeqRef.current || !response.ok) return;
    if (snapshot.hasAuthBridge
      && !responseHasMatchingCronAccount(response, snapshot.accountKey)) return;
    const data = await response.json() as { taskIds?: string[] };
    if (seq !== requestSeqRef.current) return;
    if (contextRef.current.contextKey !== snapshot.contextKey) return;
    if (contextRef.current.syncRevision !== snapshot.syncRevision) return;
    setLoaded({ contextKey: snapshot.contextKey, taskIds: new Set(data.taskIds ?? []) });
  }, []);

  useEffect(() => {
    contextRef.current = account;
  }, [account]);

  useEffect(() => {
    const unsubscribe = cronClient.onExecutionUpdated(() => { void reload(); });
    const handleUnreadChanged = () => { void reload(); };
    window.addEventListener('cron-unread-changed', handleUnreadChanged);
    return () => {
      unsubscribe();
      window.removeEventListener('cron-unread-changed', handleUnreadChanged);
    };
  }, [reload]);

  useEffect(() => {
    if (!account.ready) return;
    const requestKey = `${account.contextKey}:${account.syncRevision}`;
    if (previousRequestKeyRef.current === requestKey) return;
    previousRequestKeyRef.current = requestKey;

    requestSeqRef.current += 1;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void reload();
    });
    return () => {
      cancelled = true;
    };
  }, [account.ready, account.contextKey, account.syncRevision, account.hasAuthBridge, account.authenticated, reload]);

  useEffect(() => () => {
    requestSeqRef.current += 1;
  }, []);

  const taskIds = useMemo(() => {
    if (!account.ready || !loaded || loaded.contextKey !== account.contextKey) return EMPTY_SET;
    return loaded.taskIds;
  }, [account.ready, account.contextKey, loaded]);

  return { taskIds, reload };
}
