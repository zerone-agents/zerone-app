'use client';

import { useState, useEffect, useCallback } from 'react';
import { cronClient } from '@/lib/cron-client';
import type { CronTask, CreateCronTaskParams } from '@/types';

export function useCronTasks() {
  const [tasks, setTasks] = useState<CronTask[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const result = await cronClient.list();
      setTasks(result);
    } catch (err) {
      console.error('[useCronTasks] Failed to load tasks:', err);
    } finally {
      setLoading(false);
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
    setTasks(prev => prev.map(t => t.id === id ? { ...t, enabled } : t));
    cronClient.toggle(id, enabled).catch(err => {
      console.error('[useCronTasks] toggle failed:', err);
      setTasks(prev => prev.map(t => t.id === id ? { ...t, enabled: !enabled } : t));
    });
  }, []);

  useEffect(() => {
    const reload = () => { void load(); };
    const unsubscribeChanged = cronClient.onChanged(reload);
    const unsubscribeConnected = cronClient.onRuntimeConnected(reload);
    const handleWindowRestore = () => {
      if (document.visibilityState === 'visible') reload();
    };

    // Subscribe before loading so this snapshot is authoritative from the first render.
    reload();
    window.addEventListener('focus', handleWindowRestore);
    document.addEventListener('visibilitychange', handleWindowRestore);
    return () => {
      unsubscribeChanged();
      unsubscribeConnected();
      window.removeEventListener('focus', handleWindowRestore);
      document.removeEventListener('visibilitychange', handleWindowRestore);
    };
  }, [load]);

  return { tasks, loading, load, create, remove, fireNow, toggle };
}
