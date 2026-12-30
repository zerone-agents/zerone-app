'use client';

import type { CronTask, CreateCronTaskParams, CronExecution } from '@/types';
import type { TranslationKey } from '@/i18n';
import { subscribeCronRuntime, subscribeRuntimeWebSocketOpen } from '@/lib/runtime-websocket-client';
import { responseHasMatchingCronAccount } from '@/lib/cron/account-visibility';

const BASE = '/api/cron';

async function getJson<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, init);
  return response.json() as Promise<T>;
}

export class CronAccountMismatchError extends Error {
  constructor() {
    super('Cron response account does not match the current account');
    this.name = 'CronAccountMismatchError';
  }
}

export class CronClientError extends Error {
  constructor(message: string, public readonly code?: string) {
    super(message);
    this.name = 'CronClientError';
  }
}

export interface CronListOptions {
  signal?: AbortSignal;
  expectedAccountKey?: string | null;
  checkAccountHeader?: boolean;
}

const CRON_ERROR_TRANSLATION_KEYS: Record<string, TranslationKey> = {
  CRON_TASK_NOT_FOUND: 'cron.errorTaskNotFound',
};

export function getCronClientErrorTranslationKey(code?: string): TranslationKey | null {
  if (!code) return null;
  return CRON_ERROR_TRANSLATION_KEYS[code] ?? null;
}

export const cronClient = {
  list: async (options?: CronListOptions): Promise<CronTask[]> => {
    const init: RequestInit = {};
    if (options?.signal) init.signal = options.signal;
    if (options?.checkAccountHeader) init.cache = 'no-store';
    const response = await fetch(BASE, Object.keys(init).length > 0 ? init : undefined);
    if (options?.checkAccountHeader
      && !responseHasMatchingCronAccount(response, options.expectedAccountKey ?? null)) {
      throw new CronAccountMismatchError();
    }
    return response.json() as Promise<CronTask[]>;
  },

  create: async (params: CreateCronTaskParams): Promise<string> => {
    const data = await getJson<{ id: string }>(BASE, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params),
    });

    return data.id;
  },

  delete: async (id: string): Promise<void> => {
    const query = new URLSearchParams({ id });
    await fetch(`${BASE}?${query.toString()}`, { method: 'DELETE' });
  },

  onFire: (callback: (task: CronTask) => void): (() => void) => {
    return subscribeCronRuntime((event) => {
      if (event.type === 'cron.execution.changed' && event.payload.status === 'pending') {
        callback({
          id: event.payload.cron_task_id,
          name: event.payload.name ?? undefined,
          prompt: event.payload.prompt,
        } as CronTask);
      }
    });
  },

  onChanged: (callback: () => void): (() => void) => {
    return subscribeCronRuntime((event) => {
      if (event.type === 'cron.task.changed') callback();
    });
  },

  /**
   * Reconcile cron views with HTTP whenever the runtime socket becomes available.
   * The empty cron subscription keeps this signal scoped to active cron consumers.
   */
  onRuntimeConnected: (callback: () => void): (() => void) => {
    const unsubscribeOpen = subscribeRuntimeWebSocketOpen(callback);
    const unsubscribeCron = subscribeCronRuntime(() => {});
    return () => {
      unsubscribeOpen();
      unsubscribeCron();
    };
  },

  onExecutionUpdated: (callback: (data: { cronTaskId: string; executionId: string; status: string }) => void): (() => void) => {
    return subscribeCronRuntime((event) => {
      if (event.type === 'cron.execution.changed') {
        callback({
          cronTaskId: event.payload.cron_task_id,
          executionId: event.payload.id,
          status: event.payload.status,
        });
      }
    });
  },

  getExecutions: async (cronTaskId: string, limit = 20, offset = 0, unreadOnly = false, date?: string): Promise<{ executions: CronExecution[]; total: number }> => {
    const query = new URLSearchParams({
      cronTaskId,
      limit: String(limit),
      offset: String(offset),
    });
    if (unreadOnly) query.set('unreadOnly', 'true');
    if (date) query.set('date', date.replaceAll('/', '-'));

    const data = await getJson<{ executions: CronExecution[]; total: number }>(`${BASE}/executions?${query.toString()}`);
    return { executions: data.executions ?? [], total: data.total ?? 0 };
  },
  getExecutionDates: async (cronTaskId: string): Promise<string[]> => {
    const data = await getJson<{ dates: string[] }>(`${BASE}/executions?${new URLSearchParams({ cronTaskId, dateOptions: 'true' })}`);
    return data.dates ?? [];
  },

  fireNow: async (cronTaskId: string): Promise<{ success: boolean; message?: string }> => {
    const response = await fetch(`${BASE}/executions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cron_task_id: cronTaskId }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({})) as { error?: string; code?: string; message?: string };
      const code = typeof data.code === 'string'
        ? data.code
        : data.error === 'CRON_TASK_NOT_FOUND' ? data.error : undefined;
      const message = data.message || data.error || `Request failed with status ${response.status}`;
      throw new CronClientError(message, code);
    }
    return response.json();
  },

  // 这个函数用于启用或禁用定时任务，这是接口层的实现，前端组件会调用这个函数来切换定时任务的状态
  toggle: async (id: string, enabled: boolean): Promise<void> => {
    await getJson(`${BASE}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, enabled }),
    });
  },

  deleteExecution: async (id: string): Promise<void> => {
    await fetch(`${BASE}/executions/${id}`, { method: 'DELETE' });
  },

  markExecutionRead: async (id: string): Promise<void> => {
    await fetch(`${BASE}/executions/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ read: true }) });
    window.dispatchEvent(new Event('cron-unread-changed'));
  },
  markTaskExecutionsRead: async (cronTaskId: string): Promise<void> => {
    await fetch(`${BASE}/executions`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cronTaskId, readAll: true }) });
    window.dispatchEvent(new Event('cron-unread-changed'));
  },
  archiveExecution: async (id: string): Promise<void> => {
    await fetch(`${BASE}/executions/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ archived: true }) });
  },
  cancelExecution: async (id: string): Promise<void> => {
    await fetch(`${BASE}/executions/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cancel: true }) });
    window.dispatchEvent(new Event('cron-unread-changed'));
  },
  archiveTaskExecutions: async (cronTaskId: string): Promise<void> => {
    await fetch(`${BASE}/executions`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cronTaskId, archiveAll: true }) });
  },

  update: async (id: string, updates: { name?: string; prompt?: string; cron?: string; agentId?: string; model?: string; providerId?: string }): Promise<void> => {
    await fetch(BASE, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...updates }),
    });
  },
};
