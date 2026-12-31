'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { CronAccountMismatchError, CronClientError, cronClient } from '@/lib/cron-client';
import { filterVisibleCronTasks } from '@/lib/cron/account-visibility';
import { useCronAccountState } from '@/hooks/useCronAccountState';
import type { CronAccountState } from '@/hooks/useCronAccountState';
import type { CronTask, CreateCronTaskParams } from '@/types';

interface LoadedTasks {
  contextKey: string;
  tasks: CronTask[];
}

type CronCreateBlockedReason = 'account-sync' | 'signed-out' | null;

function getCreateBlockedReason(account: CronAccountState): CronCreateBlockedReason {
  if (!account.ready) return 'account-sync';
  if (!account.hasAuthBridge) return null;
  if (!account.authenticated) return 'signed-out';
  if (!account.syncSettled
    || !account.syncMatchesAccount
    || !account.syncVerified
    || !account.syncAccountKey
    || account.syncAccountKey !== account.accountKey) {
    return 'account-sync';
  }
  return null;
}

export function useCronTasks() {
  const account = useCronAccountState();
  const [loaded, setLoaded] = useState<LoadedTasks | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailure, setLoadFailure] = useState<'account' | 'request' | null>(null);
  const loadError = loadFailure !== null;
  const contextRef = useRef(account);
  const loadFailureRef = useRef<'account' | 'request' | null>(null);
  const previousRequestKeyRef = useRef<string | null>(null);
  const previousContextKeyRef = useRef<string | null>(null);
  const autoSyncAttemptedContextRef = useRef<string | null>(null);
  const inFlightRetrySyncRef = useRef<Promise<void> | null>(null);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const updateLoadFailure = useCallback((next: 'account' | 'request' | null) => {
    loadFailureRef.current = next;
    setLoadFailure(next);
  }, []);

  const requestAccountSyncRetry = useCallback(async (contextKey: string): Promise<boolean> => {
    const retrySync = typeof window !== 'undefined'
      ? window.electronAPI?.auth?.retryAccountSync
      : undefined;
    if (typeof retrySync !== 'function') return false;
    if (!inFlightRetrySyncRef.current) {
      inFlightRetrySyncRef.current = Promise.resolve()
        .then(() => retrySync())
        .then(() => undefined, () => undefined)
        .finally(() => {
          inFlightRetrySyncRef.current = null;
        });
    }
    await inFlightRetrySyncRef.current;
    return contextRef.current.contextKey === contextKey;
  }, []);

  const load = useCallback(async () => {
    const snapshot = contextRef.current;
    if (!snapshot.ready) return;
    if (snapshot.hasAuthBridge && !snapshot.authenticated) {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      setLoaded(null);
      updateLoadFailure(null);
      setLoading(false);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;
    const isCurrent = () => seq === requestSeqRef.current && !controller.signal.aborted
      && contextRef.current.contextKey === snapshot.contextKey
      && contextRef.current.syncRevision === snapshot.syncRevision;
    updateLoadFailure(null);
    setLoading(true);
    try {
      const result = await cronClient.list({
        signal: controller.signal,
        expectedAccountKey: snapshot.accountKey,
        checkAccountHeader: snapshot.hasAuthBridge,
      });
      if (!isCurrent()) return;
      const tasks = snapshot.hasAuthBridge
        ? filterVisibleCronTasks(result, snapshot.accountKey)
        : result;
      setLoaded({ contextKey: snapshot.contextKey, tasks });
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof CronAccountMismatchError) {
        setLoaded(null);
        updateLoadFailure('account');
      } else {
        // A transient failure does not confirm removal of the task being edited.
        updateLoadFailure('request');
      }
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [updateLoadFailure]);

  const retry = useCallback(async () => {
    const snapshot = contextRef.current;
    if (!snapshot.ready) return;
    if (snapshot.hasAuthBridge && snapshot.authenticated
      && (loadFailureRef.current === 'account' || !snapshot.syncMatchesAccount)) {
      const stillCurrent = await requestAccountSyncRetry(snapshot.contextKey);
      if (!stillCurrent) return;
    }
    await load();
  }, [load, requestAccountSyncRetry]);

  const create = useCallback(async (params: CreateCronTaskParams) => {
    const snapshot = contextRef.current;
    const blockedReason = getCreateBlockedReason(snapshot);
    if (blockedReason) {
      throw new CronClientError(
        blockedReason === 'signed-out'
          ? 'Signed-in account is required to create a Cron task'
          : 'Account sync must settle before creating a Cron task',
        blockedReason === 'signed-out' ? 'CRON_ACCOUNT_CONTEXT_MISMATCH' : 'CRON_ACCOUNT_SYNC_PENDING',
      );
    }
    const trusted = snapshot.hasAuthBridge;
    const id = await cronClient.create(
      params,
      trusted
        ? {
            trustedAccountContext: true,
            expectedAccountKey: snapshot.accountKey,
            checkAccountHeader: true,
            syncRevision: snapshot.syncRevision,
          }
        : undefined,
    );
    const current = contextRef.current;
    if (trusted && (
      !current.hasAuthBridge
      || !current.authenticated
      || current.contextKey !== snapshot.contextKey
      || current.accountKey !== snapshot.accountKey
    )) {
      throw new CronClientError(
        'Account context changed while creating a Cron task',
        'CRON_ACCOUNT_CONTEXT_MISMATCH',
      );
    }
    await load();
    return id;
  }, [load]);

  const remove = useCallback(async (id: string) => {
    await cronClient.delete(id);
    await load();
  }, [load]);

  const fireNow = useCallback(async (id: string) => {
    const result = await cronClient.fireNow(id);
    await load();
    return result;
  }, [load]);

  // 这个函数用于启用或禁用定时任务
  const toggle = useCallback(async (id: string, enabled: boolean) => {
    const contextKey = contextRef.current.contextKey;
    setLoaded((prev) => (
      prev && prev.contextKey === contextKey
        ? { ...prev, tasks: prev.tasks.map((task) => task.id === id ? { ...task, enabled } : task) }
        : prev
    ));
    cronClient.toggle(id, enabled).catch((err) => {
      console.error('[useCronTasks] toggle failed:', err);
      setLoaded((prev) => (
        prev && prev.contextKey === contextKey
          ? { ...prev, tasks: prev.tasks.map((task) => task.id === id ? { ...task, enabled: !enabled } : task) }
          : prev
      ));
    });
  }, []);

  useEffect(() => {
    contextRef.current = account;
  }, [account]);

  useEffect(() => {
    const reload = () => { void load(); };
    const unsubscribeChanged = cronClient.onChanged(reload);
    const unsubscribeConnected = cronClient.onRuntimeConnected(reload);
    const handleWindowRestore = () => {
      if (document.visibilityState === 'visible') reload();
    };

    window.addEventListener('focus', handleWindowRestore);
    document.addEventListener('visibilitychange', handleWindowRestore);
    return () => {
      unsubscribeChanged();
      unsubscribeConnected();
      window.removeEventListener('focus', handleWindowRestore);
      document.removeEventListener('visibilitychange', handleWindowRestore);
    };
  }, [load]);

  useEffect(() => {
    if (!account.ready) return;
    const requestKey = `${account.contextKey}:${account.syncRevision}`;
    if (previousRequestKeyRef.current === requestKey) return;
    const contextChanged = previousContextKeyRef.current !== account.contextKey;
    previousRequestKeyRef.current = requestKey;
    previousContextKeyRef.current = account.contextKey;

    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    if (contextChanged) {
      setLoaded(null);
      updateLoadFailure(null);
    }
    const canLoad = !account.hasAuthBridge || account.authenticated;
    if (!canLoad) {
      setLoaded(null);
      updateLoadFailure(null);
      setLoading(false);
      return;
    }
    updateLoadFailure(null);
    setLoading(true);
    void load();
  }, [account.ready, account.contextKey, account.syncRevision, account.hasAuthBridge, account.authenticated, load, updateLoadFailure]);

  useEffect(() => {
    if (!account.ready || !account.hasAuthBridge || !account.authenticated) return;
    if (loadFailure !== 'account') return;
    if (autoSyncAttemptedContextRef.current === account.contextKey) return;
    if (typeof window === 'undefined' || typeof window.electronAPI?.auth?.retryAccountSync !== 'function') return;
    autoSyncAttemptedContextRef.current = account.contextKey;
    const contextKey = account.contextKey;
    void (async () => {
      const stillCurrent = await requestAccountSyncRetry(contextKey);
      if (!stillCurrent) return;
      await load();
    })();
  }, [account.ready, account.hasAuthBridge, account.authenticated, account.contextKey, loadFailure, requestAccountSyncRetry, load]);

  useEffect(() => () => {
    requestSeqRef.current += 1;
    abortRef.current?.abort();
  }, []);

  const tasks = useMemo(() => {
    if (!account.ready || !loaded || loaded.contextKey !== account.contextKey) return [];
    if (!account.hasAuthBridge) return loaded.tasks;
    return filterVisibleCronTasks(loaded.tasks, account.accountKey);
  }, [account.ready, account.contextKey, account.hasAuthBridge, account.accountKey, loaded]);

  const canLoad = !account.hasAuthBridge || account.authenticated;
  const createBlockedReason = getCreateBlockedReason(account);
  const visibleLoading = !account.ready
    ? true
    : !canLoad
      ? false
      : loadError
        ? false
        : loading || loaded?.contextKey !== account.contextKey;

  return {
    tasks,
    loading: visibleLoading,
    loadError,
    loadFailure,
    load,
    retry,
    create,
    remove,
    fireNow,
    toggle,
    accountContextKey: account.contextKey,
    isTrustedAccount: account.hasAuthBridge && account.authenticated,
    createReady: createBlockedReason === null,
    createBlockedReason,
  };
}
