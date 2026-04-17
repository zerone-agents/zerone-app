'use client';

import type { CronTask, CreateCronTaskParams, CronExecution } from '@/types';

export const cronClient = {
  list: (): Promise<CronTask[]> => {
    return window.electronAPI?.cron?.list() ?? Promise.resolve([]);
  },

  create: (params: CreateCronTaskParams): Promise<string> => {
    return window.electronAPI?.cron?.create(params) ?? Promise.resolve('');
  },

  delete: (id: string): Promise<void> => {
    return window.electronAPI?.cron?.delete(id) ?? Promise.resolve();
  },

  onFire: (callback: (task: CronTask) => void): (() => void) => {
    return window.electronAPI?.cron?.onFire(callback) ?? (() => {});
  },

  onChanged: (callback: () => void): (() => void) => {
    if (typeof window.electronAPI?.cron?.onChanged === 'function') {
      return window.electronAPI.cron.onChanged(callback);
    }
    return () => {};
  },

  getExecutions: (cronTaskId: string, limit = 20, offset = 0): Promise<CronExecution[]> => {
    if (window.electronAPI?.cron?.getExecutions) {
      return window.electronAPI.cron.getExecutions(cronTaskId, limit, offset);
    }
    return fetch(`/api/cron/executions?cronTaskId=${cronTaskId}&limit=${limit}&offset=${offset}`)
      .then(r => r.json())
      .then(d => d.executions ?? []);
  },

  deleteExecution: (id: string): Promise<void> => {
    return fetch(`/api/cron/executions/${id}`, { method: 'DELETE' }).then(() => {});
  },
};
