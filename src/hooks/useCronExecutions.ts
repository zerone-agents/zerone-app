'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { cronClient } from '@/lib/cron-client';
import type { CronExecution } from '@/types';

const PAGE_SIZE = 20;

export function useCronExecutions(cronTaskId: string | null) {
  const [executions, setExecutions] = useState<CronExecution[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const offsetRef = useRef(0);

  const load = useCallback(async () => {
    if (!cronTaskId) {
      setExecutions([]);
      setHasMore(false);
      return;
    }
    setLoading(true);
    offsetRef.current = 0;
    try {
      const result = await cronClient.getExecutions(cronTaskId, PAGE_SIZE, 0);
      setExecutions(result);
      offsetRef.current = result.length;
      setHasMore(result.length >= PAGE_SIZE);
    } catch {
      // silently fail
    } finally {
      setLoading(false);
    }
  }, [cronTaskId]);

  const loadMore = useCallback(async () => {
    if (!cronTaskId || loading) return;
    setLoading(true);
    try {
      const result = await cronClient.getExecutions(cronTaskId, PAGE_SIZE, offsetRef.current);
      if (result.length > 0) {
        setExecutions(prev => [...prev, ...result]);
      }
      offsetRef.current += result.length;
      setHasMore(result.length >= PAGE_SIZE);
    } catch {
      // silently fail
    } finally {
      setLoading(false);
    }
  }, [cronTaskId, loading]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!cronTaskId || executions.length === 0) return;
    const hasRunning = executions.some(e => e.status === 'running');
    if (!hasRunning) return;

    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [cronTaskId, executions, load]);

  const deleteExecution = useCallback(async (id: string) => {
    await cronClient.deleteExecution(id);
    setExecutions(prev => prev.filter(e => e.id !== id));
  }, []);

  return { executions, loading, hasMore, reload: load, loadMore, deleteExecution };
}
