'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { cronClient } from '@/lib/cron-client';
import { filterVisibleCronTasks } from '@/lib/cron/account-visibility';
import { useCronAccountState } from '@/hooks/useCronAccountState';
import type { CronTask, CreateCronTaskParams } from '@/types';

interface LoadedTasks {
  contextKey: string;
  tasks: CronTask[];
}

export function useCronTasks() {
  const account = useCronAccountState();
  const [loaded, setLoaded] = useState<LoadedTasks | null>(null);
  const [loading, setLoading] = useState(true);
  const contextRef = useRef(account);
  const previousContextRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const snapshot = contextRef.current;
    if (!snapshot.ready) return;
    if (snapshot.hasAuthBridge && !snapshot.authenticated) {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      setLoaded(null);
      setLoading(false);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const result = await cronClient.list({ signal: controller.signal });
      if (seq !== requestSeqRef.current || controller.signal.aborted) return;
      if (contextRef.current.contextKey !== snapshot.contextKey) return;
      const tasks = snapshot.hasAuthBridge
        ? filterVisibleCronTasks(result, snapshot.accountKey)
        : result;
      setLoaded({ contextKey: snapshot.contextKey, tasks });
    } catch (err) {
      if (seq !== requestSeqRef.current || controller.signal.aborted) return;
      console.error('[useCronTasks] Failed to load tasks:', err);
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, []);

  const create = useCallback(async (params: CreateCronTaskParams) => {
    const id = await cronClient.create(params);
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
    if (previousContextRef.current === account.contextKey) return;
    previousContextRef.current = account.contextKey;

    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setLoaded(null);
    const canLoad = !account.hasAuthBridge || account.authenticated;
    setLoading(canLoad);
    if (canLoad) void load();
  }, [account.ready, account.contextKey, account.hasAuthBridge, account.authenticated, load]);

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
  const visibleLoading = !account.ready
    ? true
    : !canLoad
      ? false
      : loaded?.contextKey === account.contextKey
        ? loading
        : true;

  return {
    tasks,
    loading: visibleLoading,
    load,
    create,
    remove,
    fireNow,
    toggle,
    accountContextKey: account.contextKey,
  };
}
