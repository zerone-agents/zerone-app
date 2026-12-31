'use client';

import type { CronTask, CreateCronTaskParams, CronExecution } from '@/types';
import type { TranslationKey } from '@/i18n';
import { subscribeCronRuntime, subscribeRuntimeWebSocketOpen } from '@/lib/runtime-websocket-client';
import {
  CRON_ACCOUNT_CONTEXT_HEADER,
  CRON_ACCOUNT_CONTEXT_MISMATCH,
  CRON_ACCOUNT_KEY_HEADER,
  CRON_ACCOUNT_SYNC_PENDING,
  CRON_ACCOUNT_SYNC_REVISION_HEADER,
  CRON_TRUSTED_ACCOUNT_CONTEXT,
  encodeCronAccountHeader,
  responseHasMatchingCronAccount,
} from '@/lib/cron/account-visibility';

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

export interface CronCreateOptions {
  trustedAccountContext?: boolean;
  expectedAccountKey?: string | null;
  checkAccountHeader?: boolean;
  syncRevision?: number;
}

const CRON_ERROR_TRANSLATION_KEYS: Record<string, TranslationKey> = {
  CRON_TASK_NOT_FOUND: 'cron.errorTaskNotFound',
  [CRON_ACCOUNT_SYNC_PENDING]: 'cron.errorAccountSyncPending',
  [CRON_ACCOUNT_CONTEXT_MISMATCH]: 'cron.errorAccountContextMismatch',
  CRON_SERVER_ERROR: 'cron.errorServer',
  CRON_NETWORK_ERROR: 'cron.errorNetwork',
  CRON_REQUEST_FAILED: 'cron.errorRequestFailed',
};

const KNOWN_CRON_ERROR_CODES = new Set(Object.keys(CRON_ERROR_TRANSLATION_KEYS));

export function getCronClientErrorTranslationKey(code?: string): TranslationKey | null {
  if (!code) return null;
  return CRON_ERROR_TRANSLATION_KEYS[code] ?? null;
}

export function getCronClientErrorMessage(
  error: unknown,
  translate: (key: TranslationKey) => string,
): string {
  if (error instanceof CronClientError) {
    const key = getCronClientErrorTranslationKey(error.code);
    if (key) return translate(key);
  }
  return translate('cron.errorRequestFailed');
}

async function cronMutationFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new CronClientError(
      error instanceof Error ? error.message : 'Network request failed',
      'CRON_NETWORK_ERROR',
    );
  }
}

async function throwCronResponseError(response: Response): Promise<never> {
  const data = await response.json().catch(() => ({})) as {
    error?: unknown;
    code?: unknown;
    message?: unknown;
  };
  const explicitCode = typeof data.code === 'string' && data.code.length > 0
    ? data.code
    : typeof data.error === 'string' && KNOWN_CRON_ERROR_CODES.has(data.error)
      ? data.error
      : undefined;
  const code = explicitCode
    ?? (response.status === 404
      ? 'CRON_TASK_NOT_FOUND'
      : response.status >= 500
        ? 'CRON_SERVER_ERROR'
        : 'CRON_REQUEST_FAILED');
  const message = typeof data.message === 'string' && data.message.length > 0
    ? data.message
    : typeof data.error === 'string' && data.error.length > 0
      ? data.error
      : `Request failed with status ${response.status}`;
  throw new CronClientError(message, code);
}

export const cronClient = {
  list: async (options?: CronListOptions): Promise<CronTask[]> => {
    const init: RequestInit = {};
    if (options?.signal) init.signal = options.signal;
    if (options?.checkAccountHeader) init.cache = 'no-store';
    const response = await fetch(BASE, Object.keys(init).length > 0 ? init : undefined);
    if (!response.ok) await throwCronResponseError(response);
    if (options?.checkAccountHeader
      && !responseHasMatchingCronAccount(response, options.expectedAccountKey ?? null)) {
      throw new CronAccountMismatchError();
    }
    const data: unknown = await response.json();
    if (!Array.isArray(data) || !data.every(task =>
      task && typeof task.id === 'string' && task.id.length > 0
      && typeof task.cron === 'string' && typeof task.prompt === 'string'
      && Number.isFinite(task.createdAt)
      && (task.ownerAccountId == null || typeof task.ownerAccountId === 'string')
      && (task.ownerSessionId == null || typeof task.ownerSessionId === 'string')
    )) {
      throw new CronClientError('Invalid Cron task list', 'CRON_REQUEST_FAILED');
    }
    return data;
  },

  create: async (params: CreateCronTaskParams, options?: CronCreateOptions): Promise<string> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (options?.trustedAccountContext) {
      headers[CRON_ACCOUNT_CONTEXT_HEADER] = CRON_TRUSTED_ACCOUNT_CONTEXT;
      headers[CRON_ACCOUNT_KEY_HEADER] = encodeCronAccountHeader(options.expectedAccountKey ?? null);
      if (typeof options.syncRevision === 'number') {
        headers[CRON_ACCOUNT_SYNC_REVISION_HEADER] = String(options.syncRevision);
      }
    }
    const response = await cronMutationFetch(BASE, {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
    });
    if (!response.ok) await throwCronResponseError(response);
    if (options?.checkAccountHeader
      && !responseHasMatchingCronAccount(response, options.expectedAccountKey ?? null)) {
      throw new CronClientError(
        'Cron response account does not match the initiating account',
        CRON_ACCOUNT_CONTEXT_MISMATCH,
      );
    }
    const data = await response.json().catch(() => null) as { id?: unknown } | null;
    if (!data || typeof data.id !== 'string') {
      throw new CronClientError('Cron create response is invalid', 'CRON_REQUEST_FAILED');
    }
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
    const response = await cronMutationFetch(`${BASE}/executions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cron_task_id: cronTaskId }),
    });
    if (!response.ok) await throwCronResponseError(response);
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

  update: async (id: string, updates: { name?: string; prompt?: string; cron?: string; agentId?: string; model?: string; modelSelectionId?: string; providerId?: string }): Promise<void> => {
    const response = await cronMutationFetch(BASE, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...updates }),
    });
    if (!response.ok) await throwCronResponseError(response);
  },
};
