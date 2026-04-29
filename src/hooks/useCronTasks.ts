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
    await cronClient.fireNow(id);
    await load();
  }, [load]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const unsubscribe = cronClient.onChanged(() => {
      load();
    });
    return unsubscribe;
  }, [load]);

  return { tasks, loading, load, create, remove, fireNow };
}
