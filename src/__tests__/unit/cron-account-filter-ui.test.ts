import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { CronAccountMismatchError, CronClientError, cronClient, getCronClientErrorMessage } from '@/lib/cron-client';
import { translate } from '@/i18n';
import { I18nContext } from '@/components/layout/I18nProvider';
import { AppRouterContext } from '@/hooks/useAppRouter';
import { useCronCreateDialog } from '@/hooks/useCronCreateDialog';
import { getCronClientErrorTranslationKey } from '@/lib/cron-client';
import { CronTaskCreateDialogForm } from '@/components/cron/CronTaskCreateDialog';
import { CronTaskEditDialogForm } from '@/components/cron/CronTaskEditDialog';
import { CronTaskHistoryFireNow } from '@/components/cron/CronTaskHistoryFireNow';
import { CRON_ACCOUNT_KEY_HEADER, encodeCronAccountHeader } from '@/lib/cron/account-visibility';
import { useCronUnread } from '@/hooks/useCronUnread';
import type { AuthAccountSyncSettled } from '@/types';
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
const originalUpdate = cronClient.update;
const originalOnChanged = cronClient.onChanged;
const originalOnRuntimeConnected = cronClient.onRuntimeConnected;
const originalOnExecutionUpdated = cronClient.onExecutionUpdated;
const originalFetch = globalThis.fetch;
const roots: ReactTestRenderer[] = [];

function installAuth(initial: AuthState, options?: { initialSync?: AuthAccountSyncSettled }) {
  let current = initial;
  const listeners = new Set<(state: AuthState) => void>();
  const syncListeners = new Set<(notice: AuthAccountSyncSettled) => void>();
  let syncRevision = options?.initialSync?.revision ?? 0;
  let latestSync = options?.initialSync ?? null;
  let latestRequestSeq = options?.initialSync?.requestSeq ?? 0;
  const auth = {
    getState: async () => current,
    onStateChanged: (callback: (state: AuthState) => void) => {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
    getAccountSyncState: async () => ({
      revision: syncRevision,
      latest: latestSync,
      latestRequestSeq,
    }),
    onAccountSyncSettled: (callback: (notice: AuthAccountSyncSettled) => void) => {
      syncListeners.add(callback);
      return () => { syncListeners.delete(callback); };
    },
  };
  const raf = (cb: (time: number) => void) => setTimeout(() => cb(Date.now()), 0);
  (globalThis as Record<string, unknown>).requestAnimationFrame = raf;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = clearTimeout;
  const win = new EventTarget();
  Object.assign(win, {
    electronAPI: { auth },
    clearTimeout,
    setTimeout,
    clearInterval,
    setInterval,
    requestAnimationFrame: raf as unknown as (callback: FrameRequestCallback) => number,
    cancelAnimationFrame: ((id: number) => clearTimeout(id)) as unknown as (id: number) => void,
    location: { href: 'http://localhost/' },
    innerWidth: 1024,
    innerHeight: 768,
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
  });
  return {
    emit(next: AuthState) {
      current = next;
      latestRequestSeq += 1;
      for (const fn of listeners) fn(next);
    },
    emitSync(accountKey: string | null, ok = true) {
      syncRevision += 1;
      latestRequestSeq = syncRevision;
      const notice: AuthAccountSyncSettled = {
        revision: syncRevision,
        requestSeq: syncRevision,
        accountKey,
        verified: ok,
        ok,
        applied: ok,
        status: ok ? 200 : 500,
      };
      latestSync = notice;
      for (const fn of syncListeners) fn(notice);
      return notice;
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
  cronClient.update = originalUpdate;
  cronClient.onChanged = () => noop;
  cronClient.onRuntimeConnected = () => noop;
  cronClient.onExecutionUpdated = () => noop;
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
  cronClient.update = originalUpdate;
  cronClient.onChanged = originalOnChanged;
  cronClient.onRuntimeConnected = originalOnRuntimeConnected;
  cronClient.onExecutionUpdated = originalOnExecutionUpdated;
  globalThis.fetch = originalFetch;
  Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
});

const noopRouter = {
  back: noop,
  forward: noop,
  refresh: noop,
  push: () => true,
  replace: () => true,
  prefetch: noop,
  confirm: () => null,
};

function withProviders(element: React.ReactElement, locale: 'en' | 'zh' = 'en'): React.ReactElement {
  return createElement(
    I18nContext.Provider,
    { value: { locale, setLocale: noop, t: (key) => translate(locale, key) } },
    createElement(AppRouterContext.Provider, { value: noopRouter }, element),
  );
}

const initialSyncA: AuthAccountSyncSettled = {
  revision: 1,
  requestSeq: 1,
  accountKey: ACCOUNT_A,
  verified: true,
  ok: true,
  applied: true,
  status: 200,
};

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

  it('discards unread/list responses stamped for A while context is B and refreshes both only after B sync settles', async () => {
    const auth = installAuth(AUTH_A, { initialSync: initialSyncA });
    cronClient.list = originalList;
    const preSyncList = deferred<Response>();
    const preSyncUnread = deferred<Response>();
    let listCalls = 0;
    let unreadCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/cron') {
        listCalls += 1;
        if (listCalls === 1) {
          return Response.json([TASK_A], { headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_A) } });
        }
        if (listCalls === 2) return preSyncList.promise;
        return Response.json([TASK_B], { headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_B) } });
      }
      if (url.includes('/api/cron/executions?unread=true')) {
        unreadCalls += 1;
        if (unreadCalls === 1) {
          return Response.json({ taskIds: ['task-a'] }, { headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_A) } });
        }
        if (unreadCalls === 2) return preSyncUnread.promise;
        return Response.json({ taskIds: [] }, { headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_B) } });
      }
      return Response.json({ groups: [] });
    }) as typeof fetch;

    let latestTasks!: ReturnType<typeof useCronTasks>;
    let latestUnread!: ReturnType<typeof useCronUnread>;
    function Harness() {
      const tasksValue = useCronTasks();
      const unreadValue = useCronUnread();
      useEffect(() => {
        latestTasks = tasksValue;
        latestUnread = unreadValue;
      }, [tasksValue, unreadValue]);
      return null;
    }
    let root!: ReactTestRenderer;
    await act(async () => { root = create(createElement(Harness)); });
    roots.push(root);
    await waitFor(() => latestTasks.tasks.some((task) => task.id === 'task-a') && latestUnread.taskIds.has('task-a'));

    // Auth state broadcasts B before server account-sync finishes; requests must not accept A data.
    await act(async () => { auth.emit(AUTH_B); });
    await waitFor(() => listCalls >= 2 && unreadCalls >= 2);
    assert.equal(latestTasks.tasks.length, 0);
    assert.equal(latestUnread.taskIds.size, 0);
    await act(async () => {
      preSyncUnread.resolve(Response.json({ taskIds: ['task-a'] }, { headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_A) } }));
      await preSyncUnread.promise;
    });
    await flushAct();
    assert.equal(latestUnread.taskIds.size, 0, 'A-stamped unread response is discarded for B context');

    // Sync settles for B: list and unread reload together and show only B state.
    await act(async () => { auth.emitSync(ACCOUNT_B); });
    await waitFor(() => listCalls >= 3 && unreadCalls >= 3 && latestTasks.tasks.some((task) => task.id === 'task-b') && !latestTasks.loading);
    assert.equal(latestUnread.taskIds.size, 0);

    await act(async () => {
      preSyncList.resolve(Response.json([TASK_A], { headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_A) } }));
      await preSyncList.promise;
    });
    await flushAct();
    assert.deepEqual(latestTasks.tasks.map((task) => task.id), ['task-b']);
    assert.equal(JSON.stringify(latestTasks.tasks).includes('A Secret Task Name'), false);
    assert.equal(latestUnread.taskIds.has('task-a'), false);
  });

  it('rejects list responses whose account header does not match the requested context', async () => {
    globalThis.fetch = (async () => Response.json([TASK_A], {
      headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_A) },
    })) as typeof fetch;
    await assert.rejects(
      cronClient.list({ expectedAccountKey: ACCOUNT_B, checkAccountHeader: true, signal: new AbortController().signal }),
      (err: unknown) => err instanceof CronAccountMismatchError,
    );
  });

  const listResponse = (body: unknown, account = ACCOUNT_A) => Response.json(body, {
    headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(account) },
  });
  const unavailable = () => new Response('Service unavailable', { status: 503 });

  it('rejects malformed task lists before filtering or rendering any items', async () => {
    for (const body of [{ tasks: [TASK_A] }, [null], [TASK_A, { id: 'incomplete' }]]) {
      globalThis.fetch = async () => listResponse(body);
      await assert.rejects(
        cronClient.list({ expectedAccountKey: ACCOUNT_A, checkAccountHeader: true }),
        (err: unknown) => err instanceof CronClientError && err.code === 'CRON_REQUEST_FAILED',
      );
    }
  });

  for (const { scenario, respond, failure, refresh } of [
    { scenario: 'initial 503 without account headers', respond: unavailable, failure: 'request', refresh: false },
    { scenario: 'initial 200 without account headers', respond: () => Response.json([TASK_A]), failure: 'account', refresh: false },
    { scenario: 'initial 200 for another account', respond: () => listResponse([TASK_B], ACCOUNT_B), failure: 'account', refresh: false },
    { scenario: 'initial 200 with a non-array body', respond: () => listResponse({ tasks: [TASK_A] }), failure: 'request', refresh: false },
    { scenario: 'refresh for another account', respond: () => listResponse([TASK_B], ACCOUNT_B), failure: 'account', refresh: true },
    { scenario: 'refresh 503 without account headers', respond: unavailable, failure: 'request', refresh: true },
    { scenario: 'refresh network failure', respond: () => { throw new TypeError('Offline'); }, failure: 'request', refresh: true },
  ]) {
    it(`handles ${scenario} and recovers on retry`, async () => {
      installAuth(AUTH_A, { initialSync: initialSyncA });
      let reply = refresh ? () => listResponse([TASK_A]) : respond;
      globalThis.fetch = async () => reply();
      let latest!: ReturnType<typeof useCronTasks>;
      let detail!: ReturnType<typeof useCronDetailState>;
      function Harness() {
        const list = useCronTasks();
        const state = useCronDetailState(list.tasks, list.accountContextKey);
        useEffect(() => { latest = list; detail = state; }, [list, state]);
        return null;
      }
      await act(async () => { roots.push(create(createElement(Harness))); });
      await waitFor(() => !latest.loading);
      if (refresh) {
        assert.deepEqual(latest.tasks, [TASK_A]);
        await act(async () => {
          detail.setEditingTask(latest.tasks[0]);
          detail.setEditDialogOpen(true);
        });
        assert.equal(detail.editDialogOpen, true);
        reply = respond;
        await act(async () => { await latest.load(); });
      }

      const keepDraft = refresh && failure === 'request';
      assert.equal(latest.loading, false);
      assert.equal(latest.loadError, true);
      assert.equal(latest.loadFailure, failure);
      assert.deepEqual(latest.tasks, keepDraft ? [TASK_A] : []);
      assert.equal(detail.editDialogOpen, keepDraft);

      const updated = { ...TASK_A, name: 'Reloaded task' };
      reply = () => listResponse([updated]);
      await act(async () => { await latest.load(); });
      assert.equal(latest.loading, false);
      assert.equal(latest.loadError, false);
      assert.equal(latest.loadFailure, null);
      assert.deepEqual(latest.tasks, [updated]);
      assert.equal(detail.editDialogOpen, keepDraft);
      assert.deepEqual(detail.editingTask, keepDraft ? TASK_A : null);
    });
  }

  it('keeps an unsaved edit draft across focus list reloads and closes editing when the task is deleted', async () => {
    installAuth(AUTH_A);
    const refreshedTask = { ...TASK_A, name: 'A refreshed from server' };
    let listCalls = 0;
    cronClient.list = async () => {
      listCalls += 1;
      return listCalls === 1 ? [TASK_A] : [refreshedTask];
    };

    let detail!: ReturnType<typeof useCronDetailState>;
    let currentTasks: CronTask[] = [];
    let firstTask: CronTask | null = null;
    function Harness() {
      const { tasks } = useCronTasks();
      const value = useCronDetailState(tasks, ACCOUNT_A);
      useEffect(() => {
        currentTasks = tasks;
        detail = value;
      }, [tasks, value]);
      useEffect(() => {
        if (!firstTask && tasks.length > 0) {
          firstTask = tasks[0];
          value.setEditingTask(tasks[0]);
          value.setEditDialogOpen(true);
        }
      }, [tasks, value]);
      return value.editingTask
        ? createElement(CronTaskEditDialogForm, {
          open: true,
          onOpenChange: value.setEditDialogOpen,
          task: value.editingTask,
          onSubmit: async () => {},
        })
        : null;
    }
    let root!: ReactTestRenderer;
    await act(async () => { root = create(withProviders(createElement(Harness))); });
    roots.push(root);
    await waitFor(() => firstTask !== null && root.root.findAllByType('textarea').length === 1);

    const draftPrompt = 'my unsaved draft prompt';
    const textarea = root.root.findByType('textarea');
    await act(async () => { textarea.props.onChange({ target: { value: draftPrompt } }); });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => listCalls >= 2 && currentTasks[0] === refreshedTask);
    await flushAct();
    assert.equal(detail.editingTask, firstTask, 'same-account reload retains original snapshot reference');
    assert.equal(root.root.findByType('textarea').props.value, draftPrompt);

    // Deleting the task removes it from tasks; detail hook clears the edit state/snapshot.
    cronClient.list = async () => [];
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => detail.editDialogOpen === false);
    assert.equal(detail.editingTask, null);

    // A same-ID task reappearing later must not auto-reopen the old snapshot/draft.
    const resurrectedTask = {
      ...TASK_A,
      name: 'A resurrected',
      prompt: 'new prompt after reappear',
    };
    cronClient.list = async () => [resurrectedTask];
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => currentTasks[0]?.name === 'A resurrected');
    await flushAct();
    assert.equal(detail.editingTask, null);
    assert.equal(detail.editDialogOpen, false);
    assert.equal(root.root.findAllByType('textarea').length, 0);

    // Only an explicit new Edit click opens a fresh snapshot, not the old draft.
    await act(async () => {
      detail.setEditingTask(currentTasks[0]);
      detail.setEditDialogOpen(true);
    });
    await waitFor(() => root.root.findAllByType('textarea').length === 1);
    assert.equal(root.root.findByType('textarea').props.value, 'new prompt after reappear');
  });

  it('closes the create dialog on tenant context change (same user id) and resets the form draft', async () => {
    installAuth(AUTH_A);
    const accountAOtherTenant = JSON.stringify(['tenant-a-other', 'user-a']);
    let dialog!: ReturnType<typeof useCronCreateDialog>;
    function Harness({ contextKey }: { contextKey: string }) {
      const value = useCronCreateDialog(contextKey);
      useEffect(() => { dialog = value; }, [value]);
      return createElement('div', null,
        createElement('button', { id: 'open-create', onClick: () => value.onOpenChange(true) }, 'open'),
        value.open ? createElement(CronTaskCreateDialogForm, {
          key: contextKey,
          open: value.open,
          onOpenChange: value.onOpenChange,
          onSubmit: async () => {},
        }) : null,
      );
    }
    let root!: ReactTestRenderer;
    await act(async () => { root = create(withProviders(createElement(Harness, { contextKey: ACCOUNT_A }))); });
    roots.push(root);
    const openButton = () => root.root.findByProps({ id: 'open-create' });
    await act(async () => { openButton().props.onClick(); });
    assert.equal(dialog.open, true);
    const nameInput = root.root.findAllByType('input')[0];
    await act(async () => { nameInput.props.onChange({ target: { value: 'tenant A draft' } }); });
    assert.equal(root.root.findAllByType('input')[0].props.value, 'tenant A draft');

    // Same user id, different tenant = full account context change.
    await act(async () => {
      root.update(withProviders(createElement(Harness, { contextKey: accountAOtherTenant })));
    });
    assert.equal(dialog.open, false, 'create dialog closes on full account context change');
    assert.equal(root.root.findAllByType('input').length, 0);

    // Reopening mounts a fresh form with no previous tenant draft.
    await act(async () => { openButton().props.onClick(); });
    assert.equal(dialog.open, true);
    assert.equal(root.root.findAllByType('input')[0].props.value, '');
  });

  it('maps CRON_TASK_NOT_FOUND to bilingual i18n strings instead of raw error codes', () => {
    assert.equal(translate('zh', getCronClientErrorTranslationKey('CRON_TASK_NOT_FOUND')!), '任务不存在或当前账号无权访问。');
    assert.equal(translate('en', getCronClientErrorTranslationKey('CRON_TASK_NOT_FOUND')!), 'This task does not exist or is not available for the current account.');
  });

  it('history Run Now shows bilingual 404 errors without unhandled rejections or false success', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      for (const locale of ['zh', 'en'] as const) {
        cronClient.fireNow = async () => {
          throw new CronClientError('CRON_TASK_NOT_FOUND', 'CRON_TASK_NOT_FOUND');
        };
        let root!: ReactTestRenderer;
        await act(async () => {
          root = create(withProviders(createElement(CronTaskHistoryFireNow, { taskId: 'task-a' }), locale));
        });
        roots.push(root);
        const button = root.root.findByType('button');
        await act(async () => {
          button.props.onClick();
          await Promise.resolve();
          await Promise.resolve();
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        const alert = root.root.findByProps({ role: 'alert' });
        assert.equal(alert.children.join(''), translate(locale, 'cron.errorTaskNotFound'));
        await act(async () => { root.unmount(); });
        roots.pop();
      }

      // A non-success body must not be presented as a successful run.
      cronClient.fireNow = async () => ({ success: false });
      let root!: ReactTestRenderer;
      await act(async () => {
        root = create(withProviders(createElement(CronTaskHistoryFireNow, { taskId: 'task-a' }), 'en'));
      });
      roots.push(root);
      await act(async () => {
        root.root.findByType('button').props.onClick();
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      assert.equal(
        root.root.findByProps({ role: 'alert' }).children.join(''),
        translate('en', 'cron.errorRequestFailed'),
      );
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    assert.equal(unhandled.length, 0);
  });

  it('edit PATCH 404 keeps dialog and draft open with bilingual error and maps response codes', async () => {
    installAuth(AUTH_A);
    globalThis.fetch = (async () => Response.json(
      { error: 'CRON_TASK_NOT_FOUND', code: 'CRON_TASK_NOT_FOUND' },
      { status: 404 },
    )) as typeof fetch;
    await assert.rejects(
      cronClient.update('task-a', { prompt: 'x' }),
      (err: unknown) => err instanceof CronClientError && err.code === 'CRON_TASK_NOT_FOUND',
    );

    for (const locale of ['zh', 'en'] as const) {
      const closeCalls: boolean[] = [];
      let root!: ReactTestRenderer;
      await act(async () => {
        root = create(withProviders(createElement(CronTaskEditDialogForm, {
          open: true,
          onOpenChange: (open: boolean) => { closeCalls.push(open); },
          task: TASK_A,
          onSubmit: (id, updates) => cronClient.update(id, updates),
        }), locale));
      });
      roots.push(root);
      await waitFor(() => root.root.findAllByType('textarea').length === 1);
      const draft = 'keep this edit draft on PATCH 404';
      await act(async () => {
        root.root.findByType('textarea').props.onChange({ target: { value: draft } });
      });
      await act(async () => {
        const form = root.root.findByType('form');
        await form.props.onSubmit({ preventDefault: noop });
      });
      await waitFor(() => root.root.findAllByProps({ role: 'alert' }).length === 1);
      assert.equal(root.root.findByProps({ role: 'alert' }).children.join(''), translate(locale, 'cron.errorTaskNotFound'));
      assert.equal(root.root.findByType('textarea').props.value, draft);
      assert.equal(closeCalls.includes(false), false, 'dialog must stay open on same-account PATCH failure');
      await act(async () => { root.unmount(); });
      roots.pop();
    }
  });

  it('maps 500/network mutation errors to unified bilingual fallback messages', async () => {
    installAuth(AUTH_A);
    globalThis.fetch = (async () => new Response('{}', { status: 500 })) as typeof fetch;
    await assert.rejects(
      cronClient.update('task-a', { prompt: 'x' }),
      (err: unknown) => err instanceof CronClientError && err.code === 'CRON_SERVER_ERROR',
    );
    globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
    await assert.rejects(
      cronClient.update('task-a', { prompt: 'x' }),
      (err: unknown) => err instanceof CronClientError && err.code === 'CRON_NETWORK_ERROR',
    );

    for (const locale of ['zh', 'en'] as const) {
      assert.equal(
        getCronClientErrorMessage(new CronClientError('x', 'CRON_SERVER_ERROR'), (key) => translate(locale, key)),
        translate(locale, 'cron.errorServer'),
      );
      assert.equal(
        getCronClientErrorMessage(new CronClientError('x', 'CRON_NETWORK_ERROR'), (key) => translate(locale, key)),
        translate(locale, 'cron.errorNetwork'),
      );
    }

    for (const locale of ['zh', 'en'] as const) {
      let root!: ReactTestRenderer;
      await act(async () => {
        root = create(withProviders(createElement(CronTaskEditDialogForm, {
          open: true,
          onOpenChange: noop,
          task: TASK_A,
          onSubmit: async () => { throw new CronClientError('network down', 'CRON_NETWORK_ERROR'); },
        }), locale));
      });
      roots.push(root);
      await waitFor(() => root.root.findAllByType('textarea').length === 1);
      await act(async () => {
        await root.root.findByType('form').props.onSubmit({ preventDefault: noop });
      });
      await waitFor(() => root.root.findAllByProps({ role: 'alert' }).length === 1);
      assert.equal(root.root.findByProps({ role: 'alert' }).children.join(''), translate(locale, 'cron.errorNetwork'));
      await act(async () => { root.unmount(); });
      roots.pop();
    }
  });

  it('does not reset an edited prompt draft when the model catalogue arrives late', async () => {
    installAuth(AUTH_A, { initialSync: initialSyncA });
    const modelsResponse = deferred<Response>();
    let modelsCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/providers/models')) {
        modelsCalls += 1;
        if (modelsCalls === 1) return modelsResponse.promise;
        return Response.json({ groups: [] });
      }
      if (url.includes('/api/providers/options')) {
        return Response.json({ options: { default_model: 'model-1', default_model_provider: 'provider-1', default_model_selection_id: 'sel-1' } });
      }
      if (url.includes('/api/agents/activation-states')) return Response.json({ states: {} });
      if (url.includes('/api/agents')) return Response.json({ agents: [] });
      if (url.includes('/api/skills')) return Response.json({ skills: [] });
      return Response.json({});
    }) as typeof fetch;

    const taskWithModel: CronTask = {
      ...TASK_A,
      providerId: 'provider-1',
      model: 'model-1',
      modelSelectionId: 'sel-1',
    };
    let root!: ReactTestRenderer;
    await act(async () => {
      root = create(withProviders(createElement(CronTaskEditDialogForm, {
        open: true,
        onOpenChange: noop,
        task: taskWithModel,
        onSubmit: async () => {},
      })));
    });
    roots.push(root);
    await waitFor(() => modelsCalls >= 1 && root.root.findAllByType('textarea').length === 1);
    const draftPrompt = 'my prompt draft survives late model catalogue';
    await act(async () => {
      root.root.findByType('textarea').props.onChange({ target: { value: draftPrompt } });
    });

    await act(async () => {
      modelsResponse.resolve(Response.json({
        groups: [{
          provider_id: 'provider-1',
          provider_name: 'Provider 1',
          models: [{ value: 'model-1', label: 'Model 1', selectionId: 'sel-1' }],
        }],
      }));
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await flushAct();
    assert.equal(root.root.findByType('textarea').props.value, draftPrompt);
    assert.equal(root.root.findAllByProps({ role: 'alert' }).length, 0);
  });

  it('keeps a create draft on same-account submit failure and clears it on logout', async () => {
    const auth = installAuth(AUTH_A, { initialSync: initialSyncA });
    cronClient.list = async () => [];
    cronClient.create = async () => {
      throw new CronClientError('account changed', 'CRON_ACCOUNT_CONTEXT_MISMATCH');
    };
    let dialog!: ReturnType<typeof useCronCreateDialog>;
    let createIsReady = false;
    function Harness() {
      const tasks = useCronTasks();
      const createDialog = useCronCreateDialog(tasks.accountContextKey);
      useEffect(() => {
        dialog = createDialog;
        createIsReady = tasks.createReady;
      }, [createDialog, tasks.createReady]);
      const reason = tasks.createReady
        ? null
        : translate('en', tasks.createBlockedReason === 'signed-out' ? 'cron.createSignedOutHint' : 'cron.createSyncPendingHint');
      return createElement('div', null,
        createElement('button', { id: 'open-create', onClick: () => createDialog.onOpenChange(true) }, 'open'),
        createDialog.open ? createElement(CronTaskCreateDialogForm, {
          key: tasks.accountContextKey,
          open: createDialog.open,
          onOpenChange: createDialog.onOpenChange,
          onSubmit: async (params) => { await tasks.create(params); },
          submitDisabled: !tasks.createReady,
          disabledReason: reason,
        }) : null,
      );
    }
    let root!: ReactTestRenderer;
    await act(async () => { root = create(withProviders(createElement(Harness))); });
    roots.push(root);
    await waitFor(() => Boolean(dialog) && createIsReady);
    await act(async () => { root.root.findByProps({ id: 'open-create' }).props.onClick(); });
    assert.equal(dialog.open, true);
    const inputs = root.root.findAllByType('input');
    const textarea = root.root.findByType('textarea');
    await act(async () => {
      inputs[0].props.onChange({ target: { value: 'draft name' } });
      textarea.props.onChange({ target: { value: 'draft prompt' } });
    });
    await act(async () => {
      await root.root.findByType('form').props.onSubmit({ preventDefault: noop });
    });
    await waitFor(() => root.root.findAllByProps({ role: 'alert' }).length === 1);
    assert.equal(root.root.findByProps({ role: 'alert' }).children.join(''), translate('en', 'cron.errorAccountContextMismatch'));
    assert.equal(dialog.open, true);
    assert.equal(root.root.findAllByType('input')[0].props.value, 'draft name');
    assert.equal(root.root.findByType('textarea').props.value, 'draft prompt');

    await act(async () => { auth.emit({ status: 'signed_out', reason: 'no_session' }); });
    await waitFor(() => dialog.open === false);
    assert.equal(root.root.findAllByType('textarea').length, 0);
  });
});
