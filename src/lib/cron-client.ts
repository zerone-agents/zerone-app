'use client';

import type { CronTask, CreateCronTaskParams, CronExecution } from '@/types';

const BASE = '/api/cron';

let sharedEs: EventSource | null = null;
let refCount = 0;

async function getJson<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, init);
  return response.json() as Promise<T>;
}

function getSharedEventSource(): EventSource {
  if (sharedEs === null) {
    sharedEs = new EventSource(`${BASE}/events`);
  }
  refCount += 1;
  return sharedEs;
}

function releaseSharedEventSource() {
  refCount -= 1;

  if (refCount <= 0) {
    sharedEs?.close();
    sharedEs = null;
    refCount = 0;
  }
}

export const cronClient = {
  list: (): Promise<CronTask[]> => {
    return getJson<CronTask[]>(BASE);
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
    const eventSource = getSharedEventSource();
    const listener = (event: Event) => {
      if (!(event instanceof MessageEvent)) {
        return;
      }

      const data = JSON.parse(event.data) as { cronTaskId?: string; status?: string; name?: string; prompt?: string };
      if (data.cronTaskId && data.status === 'pending') {
        callback({ id: data.cronTaskId, name: data.name, prompt: data.prompt } as CronTask);
      }
    };

    eventSource.addEventListener('cron:execution-updated', listener);

    return () => {
      eventSource.removeEventListener('cron:execution-updated', listener);
      releaseSharedEventSource();
    };
  },

  onChanged: (callback: () => void): (() => void) => {
    const eventSource = getSharedEventSource();
    const listener = () => {
      callback();
    };

    eventSource.addEventListener('cron:tasks-changed', listener);

    return () => {
      eventSource.removeEventListener('cron:tasks-changed', listener);
      releaseSharedEventSource();
    };
  },

  onExecutionUpdated: (callback: (data: { cronTaskId: string; executionId: string; status: string }) => void): (() => void) => {
    const eventSource = getSharedEventSource();
    const listener = (event: Event) => {
      if (!(event instanceof MessageEvent)) {
        return;
      }
      const data = JSON.parse(event.data) as { cronTaskId?: string; executionId?: string; status?: string };
      if (data.cronTaskId && data.executionId) {
        callback({
          cronTaskId: data.cronTaskId,
          executionId: data.executionId,
          status: data.status ?? 'unknown',
        });
      }
    };

    eventSource.addEventListener('cron:execution-updated', listener);

    return () => {
      eventSource.removeEventListener('cron:execution-updated', listener);
      releaseSharedEventSource();
    };
  },

  getExecutions: async (cronTaskId: string, limit = 20, offset = 0): Promise<{ executions: CronExecution[]; total: number }> => {
    const query = new URLSearchParams({
      cronTaskId,
      limit: String(limit),
      offset: String(offset),
    });

    const data = await getJson<{ executions: CronExecution[]; total: number }>(`${BASE}/executions?${query.toString()}`);
    return { executions: data.executions ?? [], total: data.total ?? 0 };
  },

  fireNow: async (cronTaskId: string): Promise<{ success: boolean; message?: string }> => {
    const response = await fetch(`${BASE}/executions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cron_task_id: cronTaskId }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || `Request failed with status ${response.status}`);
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

  update: async (id: string, updates: { name?: string; prompt?: string; cron?: string; agentId?: string; recurring?: boolean; model?: string; providerId?: string }): Promise<void> => {
    await fetch(BASE, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...updates }),
    });
  },
};
