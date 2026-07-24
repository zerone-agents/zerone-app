'use client';

import { useState, useEffect, useCallback } from 'react';
import { cronClient } from '@/lib/cron-client';
import { notifySessionListChanged } from '@/lib/session-list-events';
import type { CronExecution } from '@/types';

const DEFAULT_PAGE_SIZE = 20;

export function useCronExecutions(cronTaskId: string | null, unreadOnly = false, date: string | null = null) {
  const [executions, setExecutions] = useState<CronExecution[]>([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeState] = useState(DEFAULT_PAGE_SIZE);
  const [total, setTotal] = useState(0);
  const [dates, setDates] = useState<string[]>([]);
  const load = useCallback(async (p: number, ps: number, background = false) => {
    if (!cronTaskId) {
      setExecutions([]);
      setTotal(0);
      return;
    }
    if (!background) setLoading(true);
    try {
      const offset = (p - 1) * ps;
      const { executions: data, total: count } = await cronClient.getExecutions(cronTaskId, ps, offset, unreadOnly, date || undefined);
      if (data.length === 0 && p > 1 && count > 0) {
        const lastPage = Math.max(1, Math.ceil(count / ps));
        setPage(lastPage);
        return;
      }
      setExecutions(data);
      setTotal(count);
    } catch {
      // silently fail
    } finally {
      if (!background) setLoading(false);
    }
  }, [cronTaskId, unreadOnly, date]);

  useEffect(() => {
    if (!cronTaskId) return;
    void cronClient.getExecutionDates(cronTaskId).then(setDates);
  }, [cronTaskId]);

  // Load data when page changes
  useEffect(() => {
    load(page, pageSize);
  }, [load, page, pageSize]);

  // Reset page when the task, page size, or result filter changes.
  useEffect(() => {
    setPage(1);
  }, [cronTaskId, pageSize, unreadOnly, date]);

  // WebSocket deltas trigger an authoritative HTTP snapshot reload.
  useEffect(() => {
    if (!cronTaskId) return;
    const reload = () => { void load(page, pageSize, true); };
    const unsubscribeUpdated = cronClient.onExecutionUpdated((data) => {
      if (data.cronTaskId === cronTaskId) {
        reload();
      }
    });
    const unsubscribeConnected = cronClient.onRuntimeConnected(reload);
    const handleWindowRestore = () => {
      if (document.visibilityState === 'visible') reload();
    };

    // A second snapshot after subscribing closes the gap between the initial load and WS setup.
    reload();
    window.addEventListener('focus', handleWindowRestore);
    document.addEventListener('visibilitychange', handleWindowRestore);
    return () => {
      unsubscribeUpdated();
      unsubscribeConnected();
      window.removeEventListener('focus', handleWindowRestore);
      document.removeEventListener('visibilitychange', handleWindowRestore);
    };
  }, [cronTaskId, page, pageSize, load]);

  const goToPage = useCallback((targetPage: number) => {
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const clamped = Math.max(1, Math.min(targetPage, totalPages));
    setPage(clamped);
  }, [total, pageSize]);

  const setPageSize = useCallback((ps: number) => {
    setPageSizeState(ps);
  }, []);

  const deleteExecution = useCallback(async (id: string) => {
    await cronClient.deleteExecution(id);
    void load(page, pageSize, true);
  }, [page, pageSize, load]);

  const archiveExecution = useCallback(async (id: string) => {
    await cronClient.archiveExecution(id);
    notifySessionListChanged();
    if (executions[0]?.id === id && page > 1 && executions.length === 1) setPage(page - 1);
    else await load(page, pageSize, true);
  }, [executions, page, pageSize, load]);

  const archiveAllExecutions = useCallback(async () => {
    if (!cronTaskId) return;
    await cronClient.archiveTaskExecutions(cronTaskId);
    notifySessionListChanged();
    setExecutions([]);
    setTotal(0);
    setPage(1);
    await load(1, pageSize, true);
  }, [cronTaskId, pageSize, load]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return {
    executions,
    loading,
    page,
    pageSize,
    total,
    totalPages,
    dates,
    setPageSize,
    goToPage,
    reload: (background = false) => load(page, pageSize, background),
    deleteExecution,
    archiveExecution,
    archiveAllExecutions,
  };
}
