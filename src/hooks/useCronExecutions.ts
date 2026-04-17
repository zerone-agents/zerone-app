'use client';

import { useState, useEffect, useCallback } from 'react';
import { cronClient } from '@/lib/cron-client';
import type { CronExecution } from '@/types';

export function useCronExecutions(cronTaskId: string | null, limit = 20) {
  const [executions, setExecutions] = useState<CronExecution[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!cronTaskId) {
      setExecutions([]);
      return;
    }
    setLoading(true);
    try {
      const result = await cronClient.getExecutions(cronTaskId, limit);
      setExecutions(result);
    } catch {
      // silently fail
    } finally {
      setLoading(false);
    }
  }, [cronTaskId, limit]);

  useEffect(() => { load(); }, [load]);

  // Auto-refresh if any execution is running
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

  return { executions, loading, reload: load, deleteExecution };
}
