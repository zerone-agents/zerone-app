import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { cronClient } from '@/lib/cron-client';
import { useCronTasks } from '@/hooks/useCronTasks';
import { useCronDetailState } from '@/hooks/useCronDetailState';
import type { AuthState, CronTask } from '@/types';

const ACCOUNT_A = JSON.stringify(['tenant-a', 'user-a']);
const ACCOUNT_B = JSON.stringify(['tenant-b', 'user-b']);
const AUTH_A: AuthState = {
  status: 'authenticated',
  user: {
    id: 'user-a',
    username: 'alice',
    email: 'alice@example.com',
    display_name: 'Alice',
    tenant_id: 'tenant-a',
    org_id: 'org-a',
    roles: [],
    permissions: [],
  },
};
const AUTH_B: AuthState = {
  status: 'authenticated',
  user: {
    id: 'user-b',
    username: 'bob',
    email: 'bob@example.com',
    display_name: 'Bob',
    tenant_id: 'tenant-b',
    org_id: 'org-b',
    roles: [],
    permissions: [],
  },
};

const TASK_A: CronTask = {
  id: 'task-a',
  name: 'A Secret Task Name',
  cron: '0 9 * * *',
  prompt: 'A secret prompt text',
  createdAt: 1,
  ownerSessionId: 'session-a',
  ownerAccountId: ACCOUNT_A,
};
const TASK_B: CronTask = {
  id: 'task-b',
  name: 'B Task Name',
  cron: '0 10 * * *',
  prompt: 'B prompt text',
  createdAt: 2,
  ownerSessionId: 'session-b',
  ownerAccountId: ACCOUNT_B,
};
const LEGACY_TASK: CronTask = {
  id: 'task-legacy',
  name: 'Legacy Shared Task',
  cron: '0 11 * * *',
  prompt: 'legacy prompt text',
  createdAt: 3,
};

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const noop = () => undefined;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalList = cronClient.list;
const originalCreate = cronClient.create;
const originalDelete = cronClient.delete;
const originalFireNow = cronClient.fireNow;
const originalToggle = cronClient.toggle;
const originalOnChanged = cronClient.onChanged;
const originalOnRuntimeConnected = cronClient.onRuntimeConnected;
const roots: ReactTestRenderer[] = [];

function installAuth(initial: AuthState) {
  let current = initial;
  let listener: ((state: AuthState) => void) | null = null;
  const auth = {
    getState: async () => current,
    onStateChanged: (callback: (state: AuthState) => void) => {
      listener = callback;
      return () => {
        if (listener === callback) listener = null;
      };
    },
  };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { electronAPI: { auth }, addEventListener: noop, removeEventListener: noop },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { visibilityState: 'visible', addEventListener: noop, removeEventListener: noop },
  });
  return {
    emit(next: AuthState) {
      current = next;
      listener?.(next);
    },
  };
}

async function flushAct() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function waitFor(check: () => boolean, timeoutMs = 500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  cronClient.create = originalCreate;
  cronClient.delete = originalDelete;
  cronClient.fireNow = originalFireNow;
  cronClient.toggle = originalToggle;
  cronClient.onChanged = () => noop;
  cronClient.onRuntimeConnected = () => noop;
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => { root.unmount(); });
  }
  cronClient.list = originalList;
  cronClient.create = originalCreate;
  cronClient.delete = originalDelete;
  cronClient.fireNow = originalFireNow;
  cronClient.toggle = originalToggle;
  cronClient.onChanged = originalOnChanged;
  cronClient.onRuntimeConnected = originalOnRuntimeConnected;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
});

describe('Cron task center account-scoped UI state', () => {
  it('B cannot see A task names/prompts; switching back to A restores A while legacy stays shared', async () => {
    const auth = installAuth(AUTH_A);
    const calls: Array<Deferred<CronTask[]>> = [];
    cronClient.list = (options) => {
      const next = deferred<CronTask[]>();
      calls.push(next);
      assert.ok(options?.signal, 'list request should carry an abort signal');
      return next.promise;
    };

    let latest!: ReturnType<typeof useCronTasks>;
    function Harness() {
      const value = useCronTasks();
      useEffect(() => { latest = value; }, [value]);
      return null;
    }
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(Harness)); });
    roots.push(root);
    await waitFor(() => calls.length === 1);
    await act(async () => { calls[0].resolve([TASK_A, LEGACY_TASK]); await Promise.resolve(); });
    await flushAct();
    assert.deepEqual(latest.tasks.map((task) => task.id).sort(), ['task-a', 'task-legacy']);

    await act(async () => { auth.emit(AUTH_B); });
    await waitFor(() => calls.length === 2);
    assert.equal(latest.tasks.length, 0, 'A list disappears immediately on account switch');
    await act(async () => { calls[1].resolve([TASK_B, LEGACY_TASK]); await Promise.resolve(); });
    await flushAct();
    assert.deepEqual(latest.tasks.map((task) => task.id).sort(), ['task-b', 'task-legacy']);
    assert.equal(JSON.stringify(latest.tasks).includes('A Secret Task Name'), false);
    assert.equal(JSON.stringify(latest.tasks).includes('A secret prompt text'), false);

    await act(async () => { auth.emit(AUTH_A); });
    await waitFor(() => calls.length === 3);
    await act(async () => { calls[2].resolve([TASK_A, LEGACY_TASK]); await Promise.resolve(); });
    await flushAct();
    assert.deepEqual(latest.tasks.map((task) => task.id).sort(), ['task-a', 'task-legacy']);
  });

  it('discards a late A list response that resolves after B logs in', async () => {
    const auth = installAuth(AUTH_A);
    const calls: Array<{ deferred: Deferred<CronTask[]>; signal?: AbortSignal }> = [];
    cronClient.list = (options) => {
      const next = deferred<CronTask[]>();
      calls.push({ deferred: next, signal: options?.signal });
      return next.promise;
    };

    let latest!: ReturnType<typeof useCronTasks>;
    function Harness() {
      const value = useCronTasks();
      useEffect(() => { latest = value; }, [value]);
      return null;
    }
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(Harness)); });
    roots.push(root);
    await waitFor(() => calls.length === 1);

    await act(async () => { auth.emit(AUTH_B); });
    await waitFor(() => calls.length === 2);
    assert.equal(calls[0].signal?.aborted, true);
    await act(async () => { calls[1].deferred.resolve([TASK_B]); await Promise.resolve(); });
    await flushAct();
    assert.deepEqual(latest.tasks.map((task) => task.id), ['task-b']);

    await act(async () => { calls[0].deferred.resolve([TASK_A, LEGACY_TASK]); await Promise.resolve(); });
    await flushAct();
    assert.deepEqual(latest.tasks.map((task) => task.id), ['task-b'], 'late A snapshot must not overwrite B');
    assert.equal(JSON.stringify(latest.tasks).includes('A Secret Task Name'), false);
  });

  it('defensively filters A-account tasks if a racing server list still returns them for B', async () => {
    installAuth(AUTH_B);
    cronClient.list = async () => [TASK_A, TASK_B, LEGACY_TASK];

    let latest!: ReturnType<typeof useCronTasks>;
    function Harness() {
      const value = useCronTasks();
      useEffect(() => { latest = value; }, [value]);
      return null;
    }
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(Harness)); });
    roots.push(root);
    await waitFor(() => !latest.loading && latest.tasks.length > 0);
    assert.deepEqual(latest.tasks.map((task) => task.id).sort(), ['task-b', 'task-legacy']);
    assert.equal(JSON.stringify(latest.tasks).includes('A secret prompt text'), false);
  });

  it('closes an open A detail on account switch and does not refill it when switching back', async () => {
    let detail!: ReturnType<typeof useCronDetailState>;
    interface Props {
      tasks: CronTask[];
      accountKey: string;
    }
    function Harness({ tasks, accountKey }: Props) {
      const value = useCronDetailState(tasks, accountKey);
      useEffect(() => { detail = value; }, [value]);
      return null;
    }
    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(createElement(Harness, { tasks: [TASK_A], accountKey: ACCOUNT_A }));
    });
    roots.push(root);
    await act(async () => {
      detail.setSelectedTask(TASK_A);
      detail.setEditingTask(TASK_A);
      detail.setView('history');
      detail.setEditDialogOpen(true);
      detail.setAlertMessage('A failure');
    });
    assert.equal(detail.view, 'history');
    assert.equal(detail.selectedTask?.id, 'task-a');
    assert.equal(detail.editingTask?.id, 'task-a');
    assert.equal(detail.editDialogOpen, true);

    // Even if stale task rows are still present in this render, the scoped
    // selection closes immediately because it belongs to account A.
    await act(async () => {
      root.update(createElement(Harness, { tasks: [TASK_A], accountKey: ACCOUNT_B }));
    });
    assert.equal(detail.view, 'list');
    assert.equal(detail.selectedTask, null);
    assert.equal(detail.editingTask, null);
    assert.equal(detail.editDialogOpen, false);
    assert.equal(detail.alertMessage, null);

    await act(async () => {
      root.update(createElement(Harness, { tasks: [TASK_A], accountKey: ACCOUNT_A }));
    });
    assert.equal(detail.view, 'list');
    assert.equal(detail.selectedTask, null, 'old A detail must not reappear after switching back');
    assert.equal(detail.editingTask, null);
    assert.equal(detail.editDialogOpen, false);
  });
});
