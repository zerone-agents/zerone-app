import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { AuthAccountSyncSettled, AuthAccountSyncStateSnapshot, AuthState, CronTask, CreateCronTaskParams } from '@/types';
import {
  closeDb,
  createProvider,
  getDb,
  setCurrentAccountKey,
  setDefaultProviderId,
  setProviderOptions,
  upsertProviderPreset,
} from '@/lib/db';
import { CronService } from '@/lib/cron/cron-service';
import { CronRuntime } from '@/lib/cron/cron-runtime';
import { CronTaskCreateDialogForm } from '@/components/cron/CronTaskCreateDialog';
import { CronTaskEditDialogForm } from '@/components/cron/CronTaskEditDialog';
import { Select } from '@/components/ui/select';
import { getCronAgentSelectOptions } from '@/lib/cron/agent-options';
import { I18nContext } from '@/components/layout/I18nProvider';
import { AppRouterContext } from '@/hooks/useAppRouter';
import { clearProviderModelsCache } from '@/hooks/useProviderModels';
import { useCronCreateDialog } from '@/hooks/useCronCreateDialog';
import { useCronTasks } from '@/hooks/useCronTasks';
import { clearAgentCache } from '@/lib/remote-agents';
import { cronClient } from '@/lib/cron-client';
import { getCronBoundModelFallbackOption, getCronModelSelectionValue } from '@/lib/cron/model-selection';
import { resolveTaskModel } from '@/lib/cron/headless-executor';
import { useCronAccountState, type CronAccountState } from '@/hooks/useCronAccountState';
import { translate } from '@/i18n';
import {
  CRON_ACCOUNT_CONTEXT_HEADER,
  CRON_ACCOUNT_KEY_HEADER,
  CRON_TRUSTED_ACCOUNT_CONTEXT,
  encodeCronAccountHeader,
} from '@/lib/cron/account-visibility';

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
const INITIAL_SYNC_A: AuthAccountSyncSettled = {
  revision: 1,
  requestSeq: 1,
  accountKey: ACCOUNT_A,
  verified: true,
  ok: true,
  applied: true,
  status: 200,
};

const GROUPS = [
  {
    provider_id: 'p1',
    provider_name: 'Provider 1',
    models: [
      { value: 'm1', label: 'Model 1', selectionId: 's1' },
      { value: 'manual-model', label: 'Manual Model', selectionId: 'manual-selection' },
    ],
  },
  {
    provider_id: 'p2',
    provider_name: 'Provider 2',
    models: [{ value: 'm2', label: 'Model 2', selectionId: 's2' }],
  },
];
const DEFAULT_OPTIONS = {
  options: {
    default_model: 'm2',
    default_model_provider: 'p2',
    default_model_selection_id: 's2',
  },
};
const M2_TRIPLE = { provider_id: 'p2', model: 'm2', model_selection_id: 's2' };

type CronGlobal = typeof globalThis & {
  __zerone_cron_service__?: InstanceType<typeof CronService>;
  __zerone_cron_runtime__?: InstanceType<typeof CronRuntime>;
};
const cronGlobal = globalThis as CronGlobal;

let tmpDir: string | undefined;
const originalDataDir = process.env.ZERONE_DATA_DIR;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalFetch = globalThis.fetch;
const cleanupDirs: string[] = [];
const roots: ReactTestRenderer[] = [];

process.on('exit', () => {
  for (const dir of cleanupDirs) {
    try {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* ignore */ }
  }
});

const noop = () => undefined;
const noopRouter = {
  back: noop,
  forward: noop,
  refresh: noop,
  push: () => true,
  replace: () => true,
  prefetch: noop,
  confirm: () => null,
};

function withProviders(element: React.ReactElement): React.ReactElement {
  return createElement(
    I18nContext.Provider,
    { value: { locale: 'en', setLocale: noop, t: (key) => translate('en', key) } },
    createElement(AppRouterContext.Provider, { value: noopRouter }, element),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function installWindow(auth?: {
  getState: () => Promise<AuthState>;
  onStateChanged: (callback: (state: AuthState) => void) => () => void;
}) {
  const raf = (cb: (time: number) => void) => setTimeout(() => cb(Date.now()), 0);
  (globalThis as Record<string, unknown>).requestAnimationFrame = raf;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = clearTimeout;
  const win = new EventTarget();
  Object.assign(win, {
    ...(auth ? { electronAPI: { auth } } : {}),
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
}

function installAuth(initial: AuthState, initialSync?: AuthAccountSyncSettled) {
  let current = initial;
  const listeners = new Set<(state: AuthState) => void>();
  const syncListeners = new Set<(notice: AuthAccountSyncSettled) => void>();
  let syncRevision = initialSync?.revision ?? 0;
  let latestSync = initialSync ?? null;
  let latestRequestSeq = initialSync?.requestSeq ?? 0;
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
  installWindow(auth);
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
    },
  };
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function flushAsync() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function makeNextRequest(url: string, init?: RequestInit) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { NextRequest } = require('next/server');
  return new NextRequest(url, init);
}

interface ProviderFetchControl {
  models?: () => Promise<Response> | Response;
  options?: () => Promise<Response> | Response;
  states?: () => Promise<Response> | Response;
}

function installFetch(control: ProviderFetchControl = {}) {
  let postCount = 0;
  const patchBodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (url === '/api/cron' && method === 'GET') {
      const route = await import('@/app/api/cron/route');
      return route.GET();
    }
    if (url === '/api/cron' && method === 'POST') {
      postCount += 1;
      const route = await import('@/app/api/cron/route');
      return route.POST(makeNextRequest('http://localhost/api/cron', {
        method: 'POST',
        headers: init?.headers as HeadersInit,
        body: init?.body as BodyInit,
      }));
    }
    if (url === '/api/cron' && method === 'PATCH') {
      patchBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      const route = await import('@/app/api/cron/route');
      return route.PATCH(makeNextRequest('http://localhost/api/cron', {
        method: 'PATCH',
        headers: init?.headers as HeadersInit,
        body: init?.body as BodyInit,
      }));
    }
    if (url.includes('/api/providers/models')) {
      return control.models ? control.models() : Response.json({ groups: GROUPS });
    }
    if (url.includes('/api/providers/options')) {
      return control.options ? control.options() : Response.json(DEFAULT_OPTIONS);
    }
    if (url.includes('/api/providers/sync')) return Response.json({ ok: true });
    if (url.includes('/api/agents/activation-states')) {
      return control.states
        ? control.states()
        : Response.json({ states: { 'agent-default': true, 'agent-other': true } });
    }
    if (url.includes('/api/skills')) return Response.json({ skills: [] });
    return Response.json({ ok: true });
  }) as typeof fetch;
  return { getPostCount: () => postCount, getPatchBodies: () => patchBodies };
}

async function seedTask(
  name: string,
  prompt: string,
  model?: { providerId: string; model: string; modelSelectionId: string },
  agentId?: string,
): Promise<string> {
  setCurrentAccountKey(ACCOUNT_A);
  const route = await import('@/app/api/cron/route');
  const response = await route.POST(makeNextRequest('http://localhost/api/cron', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [CRON_ACCOUNT_CONTEXT_HEADER]: CRON_TRUSTED_ACCOUNT_CONTEXT,
      [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_A),
    },
    body: JSON.stringify({
      name,
      prompt,
      cron: '0 9 * * 1-5',
      ...(model ?? {}),
      ...(agentId ? { agentId } : {}),
    }),
  }));
  assert.equal(response.status, 200);
  return (await response.json()).id as string;
}

async function getTask(id: string): Promise<CronTask> {
  const tasks = await cronClient.list({ expectedAccountKey: ACCOUNT_A, checkAccountHeader: true });
  const task = tasks.find((item) => item.id === id);
  assert.ok(task, `task ${id} should exist`);
  return task;
}

async function mount(element: React.ReactElement): Promise<ReactTestRenderer> {
  let root!: ReactTestRenderer;
  await act(async () => { root = create(withProviders(element)); });
  roots.push(root);
  return root;
}

async function unmount(root: ReactTestRenderer) {
  await act(async () => { root.unmount(); });
  const index = roots.indexOf(root);
  if (index >= 0) roots.splice(index, 1);
}

function modelSelect(root: ReactTestRenderer) {
  const found = root.root.findAllByType(Select).find((node) => (
    typeof node.props.value === 'string' && node.props.value.startsWith('[')
  ));
  assert.ok(found, 'model select should have a catalogue selection');
  return found;
}

function agentSelect(root: ReactTestRenderer) {
  const first = root.root.findAllByType(Select)[0];
  assert.ok(first, 'agent select should exist');
  return first;
}

async function submitForm(root: ReactTestRenderer) {
  await act(async () => {
    await root.root.findByType('form').props.onSubmit({ preventDefault: noop });
  });
}

function readModelTriple(id: string) {
  return getDb().prepare(
    'SELECT provider_id, model_id AS model, model_selection_id, prompt FROM cron_tasks WHERE id = ?',
  ).get(id) as { provider_id: string | null; model: string | null; model_selection_id: string | null; prompt: string };
}

function createFlowHarness() {
  let latestTasks!: ReturnType<typeof useCronTasks>;
  let latestDialog!: ReturnType<typeof useCronCreateDialog>;
  let latestAccount!: CronAccountState;
  function Harness() {
    const tasks = useCronTasks();
    const account = useCronAccountState();
    const createDialog = useCronCreateDialog(tasks.accountContextKey);
    useEffect(() => {
      latestTasks = tasks;
      latestDialog = createDialog;
      latestAccount = account;
    }, [tasks, createDialog, account]);
    return createElement('div', null,
      createElement('button', {
        id: 'open-create',
        onClick: () => createDialog.onOpenChange(true),
      }, 'open'),
      createDialog.open ? createElement(CronTaskCreateDialogForm, {
        key: tasks.accountContextKey,
        open: createDialog.open,
        onOpenChange: createDialog.onOpenChange,
        onSubmit: async (params) => { await tasks.create(params); },
        submitDisabled: !tasks.createReady,
        accountContextKey: tasks.accountContextKey,
      }) : null,
    );
  }
  return {
    element: createElement(Harness),
    getTasks: () => latestTasks,
    getDialog: () => latestDialog,
    getAccount: () => latestAccount,
  };
}

function createSnapshotAuth(
  initial: AuthState,
  readSnapshot: () => Promise<AuthAccountSyncStateSnapshot>,
) {
  let current = initial;
  const listeners = new Set<(state: AuthState) => void>();
  const syncListeners = new Set<(notice: AuthAccountSyncSettled) => void>();
  let syncRevision = INITIAL_SYNC_A.revision;
  let requestSeqCounter = INITIAL_SYNC_A.requestSeq;
  let latestRequestSeq = INITIAL_SYNC_A.requestSeq;
  const auth = {
    getState: async () => current,
    onStateChanged: (callback: (state: AuthState) => void) => {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
    getAccountSyncState: readSnapshot,
    onAccountSyncSettled: (callback: (notice: AuthAccountSyncSettled) => void) => {
      syncListeners.add(callback);
      return () => { syncListeners.delete(callback); };
    },
  };
  installWindow(auth);
  return {
    auth,
    emit(next: AuthState) {
      current = next;
      latestRequestSeq = ++requestSeqCounter;
      for (const fn of listeners) fn(next);
    },
    emitSync(accountKey: string | null, ok = true) {
      syncRevision += 1;
      const requestSeq = latestRequestSeq || ++requestSeqCounter;
      const notice: AuthAccountSyncSettled = {
        revision: syncRevision,
        requestSeq,
        accountKey,
        verified: ok,
        ok,
        applied: ok,
        status: ok ? 200 : 500,
      };
      for (const fn of syncListeners) fn(notice);
      return notice;
    },
    getLatestRequestSeq: () => latestRequestSeq,
  };
}

function seedExecutableGlobalDefault() {
  upsertProviderPreset({
    key: 'exec-preset-p2',
    name: 'Execution Provider 2',
    protocol: 'openai',
    auth_style: 'api_key',
    base_url: 'https://example.invalid/v1',
    default_models_json: JSON.stringify([
      { modelId: 'm2', selectionId: 's2', displayName: 'Model 2' },
    ]),
    synced_at: new Date().toISOString(),
  });
  createProvider({
    name: 'Execution Provider 2',
    protocol: 'openai',
    base_url: 'https://example.invalid/v1',
    api_key: 'sk-test-execution',
    preset_key: 'exec-preset-p2',
    is_builtin: 0,
  });
  const inserted = getDb().prepare('SELECT id FROM api_providers WHERE name = ?').get('Execution Provider 2') as { id: string };
  getDb().prepare('UPDATE api_providers SET id = ? WHERE id = ?').run('p2', inserted.id);
  setDefaultProviderId('p2');
  setProviderOptions('__global__', {
    default_model: 'm2',
    default_model_selection_id: 's2',
    default_model_provider: 'p2',
  });
}

function submitButton(root: ReactTestRenderer) {
  return root.root.findAll((node) => node.type === 'button' && node.props.type === 'submit')[0];
}

describe('Cron round-3 model/agent selection and A-B-A sync gate', () => {
  beforeEach(async () => {
    clearProviderModelsCache();
    clearAgentCache();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-round3-'));
    cleanupDirs.push(tmpDir);
    process.env.ZERONE_DATA_DIR = tmpDir;
    closeDb();
    getDb();
    const runtime = new CronRuntime({
      executor: async () => ({ output: '' }),
      ownerExecutor: async () => ({ output: '' }),
      isOwnerSessionBusy: () => true,
    });
    cronGlobal.__zerone_cron_runtime__ = runtime;
    cronGlobal.__zerone_cron_service__ = new CronService(runtime);
    await runtime.start();
    setCurrentAccountKey(ACCOUNT_A);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => { root.unmount(); });
    }
    await cronGlobal.__zerone_cron_service__?.stop({ drainMs: 0 });
    delete cronGlobal.__zerone_cron_service__;
    delete cronGlobal.__zerone_cron_runtime__;
    closeDb();
    clearProviderModelsCache();
    clearAgentCache();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = undefined;
    if (originalDataDir === undefined) delete process.env.ZERONE_DATA_DIR;
    else process.env.ZERONE_DATA_DIR = originalDataDir;
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  it('keeps bound p2/m2/s2 when opening a task after p1/m1/s1 preheats the form', async () => {
    installAuth(AUTH_A, INITIAL_SYNC_A);
    installFetch();
    const taskP1Id = await seedTask('P1 task', 'prompt p1', {
      providerId: 'p1', model: 'm1', modelSelectionId: 's1',
    });
    const taskP2Id = await seedTask('P2 task', 'prompt p2', {
      providerId: 'p2', model: 'm2', modelSelectionId: 's2',
    });
    const taskP1 = await getTask(taskP1Id);
    const taskP2 = await getTask(taskP2Id);

    const renderForm = (task: CronTask) => createElement(CronTaskEditDialogForm, {
      open: true,
      onOpenChange: noop,
      task,
      accountContextKey: ACCOUNT_A,
      onSubmit: async (id, updates) => { await cronClient.update(id, updates); },
    });
    const root = await mount(renderForm(taskP1));
    await waitFor(() => root.root.findByType('textarea')?.props.value === 'prompt p1');
    assert.equal(modelSelect(root).props.value, getCronModelSelectionValue('p1', 's1'));

    await act(async () => { root.update(withProviders(renderForm(taskP2))); });
    await waitFor(() => root.root.findByType('textarea')?.props.value === 'prompt p2');
    assert.equal(modelSelect(root).props.value, getCronModelSelectionValue('p2', 's2'));
    await act(async () => {
      root.root.findByType('textarea').props.onChange({ target: { value: 'only prompt changed on p2' } });
    });
    await submitForm(root);
    assert.deepEqual(readModelTriple(taskP2Id), {
      ...M2_TRIPLE,
      prompt: 'only prompt changed on p2',
    });
    assert.deepEqual(readModelTriple(taskP1Id), {
      provider_id: 'p1', model: 'm1', model_selection_id: 's1', prompt: 'prompt p1',
    });
  });

  it('lands global default m2 triple regardless of catalogue/settings arrival order on real POST', async () => {
    installAuth(AUTH_A, INITIAL_SYNC_A);
    const ids: string[] = [];

    for (const order of ['catalog-first', 'settings-first'] as const) {
      clearProviderModelsCache();
      const modelsDeferred = deferred<Response>();
      const optionsDeferred = deferred<Response>();
      let modelCalls = 0;
      let optionCalls = 0;
      installFetch({
        models: () => { modelCalls += 1; return modelsDeferred.promise; },
        options: () => { optionCalls += 1; return optionsDeferred.promise; },
      });
      let createdId = '';
      const root = await mount(createElement(CronTaskCreateDialogForm, {
        open: true,
        onOpenChange: noop,
        accountContextKey: `order-${order}`,
        onSubmit: async (params: CreateCronTaskParams) => {
          createdId = await cronClient.create(params, {
            trustedAccountContext: true,
            expectedAccountKey: ACCOUNT_A,
            checkAccountHeader: true,
          });
        },
      }));
      await waitFor(() => modelCalls > 0 && optionCalls > 0);

      if (order === 'catalog-first') {
        await act(async () => {
          modelsDeferred.resolve(Response.json({ groups: GROUPS }));
          await modelsDeferred.promise;
        });
        await waitFor(() => {
          try { return modelSelect(root).props.value === getCronModelSelectionValue('p1', 's1'); } catch { return false; }
        });
        await act(async () => {
          root.root.findAllByType('input')[0].props.onChange({ target: { value: `draft-${order}` } });
          root.root.findByType('textarea').props.onChange({ target: { value: `prompt-${order}` } });
        });
        await act(async () => {
          optionsDeferred.resolve(Response.json(DEFAULT_OPTIONS));
          await optionsDeferred.promise;
        });
      } else {
        await act(async () => {
          optionsDeferred.resolve(Response.json(DEFAULT_OPTIONS));
          await optionsDeferred.promise;
        });
        await act(async () => {
          root.root.findAllByType('input')[0].props.onChange({ target: { value: `draft-${order}` } });
          root.root.findByType('textarea').props.onChange({ target: { value: `prompt-${order}` } });
        });
        await act(async () => {
          modelsDeferred.resolve(Response.json({ groups: GROUPS }));
          await modelsDeferred.promise;
        });
      }

      await waitFor(() => modelSelect(root).props.value === getCronModelSelectionValue('p2', 's2'));
      assert.equal(root.root.findAllByType('input')[0].props.value, `draft-${order}`);
      assert.equal(root.root.findByType('textarea').props.value, `prompt-${order}`);
      await submitForm(root);
      assert.ok(createdId);
      ids.push(createdId);
      assert.deepEqual(readModelTriple(createdId), {
        ...M2_TRIPLE,
        prompt: `prompt-${order}`,
      });
      await unmount(root);
    }
    assert.equal(new Set(ids).size, 2);
  });

  it('upgrades an unbound edit from provisional m1 to m2 on PATCH and never overwrites manual choice', async () => {
    installAuth(AUTH_A, INITIAL_SYNC_A);
    const modelsDeferred = deferred<Response>();
    const optionsDeferred = deferred<Response>();
    let modelCalls = 0;
    installFetch({
      models: () => { modelCalls += 1; return modelsDeferred.promise; },
      options: () => optionsDeferred.promise,
    });
    const unboundId = await seedTask('Unbound edit', 'original unbound prompt');
    const unboundTask = await getTask(unboundId);
    const editRoot = await mount(createElement(CronTaskEditDialogForm, {
      open: true,
      onOpenChange: noop,
      task: unboundTask,
      accountContextKey: ACCOUNT_A,
      onSubmit: async (id, updates) => { await cronClient.update(id, updates); },
    }));
    await waitFor(() => modelCalls > 0 && editRoot.root.findByType('textarea')?.props.value === 'original unbound prompt');
    await act(async () => {
      editRoot.root.findByType('textarea').props.onChange({ target: { value: 'unbound prompt edited before defaults' } });
    });
    await act(async () => { modelsDeferred.resolve(Response.json({ groups: GROUPS })); });
    await flushAsync();
    await act(async () => { optionsDeferred.resolve(Response.json(DEFAULT_OPTIONS)); });
    await waitFor(() => modelSelect(editRoot).props.value === getCronModelSelectionValue('p2', 's2'));
    assert.equal(editRoot.root.findByType('textarea').props.value, 'unbound prompt edited before defaults');
    await submitForm(editRoot);
    assert.deepEqual(readModelTriple(unboundId), {
      ...M2_TRIPLE,
      prompt: 'unbound prompt edited before defaults',
    });
    await unmount(editRoot);

    clearProviderModelsCache();
    const manualOptions = deferred<Response>();
    installFetch({
      options: () => manualOptions.promise,
    });
    let manualCreatedId = '';
    const manualRoot = await mount(createElement(CronTaskCreateDialogForm, {
      open: true,
      onOpenChange: noop,
      accountContextKey: 'manual-model',
      onSubmit: async (params: CreateCronTaskParams) => {
        manualCreatedId = await cronClient.create(params, {
          trustedAccountContext: true,
          expectedAccountKey: ACCOUNT_A,
          checkAccountHeader: true,
        });
      },
    }));
    await waitFor(() => {
      try { return modelSelect(manualRoot).props.value === getCronModelSelectionValue('p1', 's1'); } catch { return false; }
    });
    await act(async () => {
      manualRoot.root.findAllByType('input')[0].props.onChange({ target: { value: 'Manual model task' } });
      manualRoot.root.findByType('textarea').props.onChange({ target: { value: 'manual prompt draft' } });
      modelSelect(manualRoot).props.onValueChange(
        getCronModelSelectionValue('p1', 'manual-selection'),
      );
    });
    await act(async () => { manualOptions.resolve(Response.json(DEFAULT_OPTIONS)); });
    await flushAsync();
    assert.equal(modelSelect(manualRoot).props.value, getCronModelSelectionValue('p1', 'manual-selection'));
    assert.equal(manualRoot.root.findByType('textarea').props.value, 'manual prompt draft');
    await submitForm(manualRoot);
    assert.deepEqual(readModelTriple(manualCreatedId), {
      provider_id: 'p1',
      model: 'manual-model',
      model_selection_id: 'manual-selection',
      prompt: 'manual prompt draft',
    });
  });

  it('requires a new A sync receipt after A→B→A before enabling create, keeping new-A draft', async () => {
    const auth = installAuth(AUTH_A, INITIAL_SYNC_A);
    const routeFetch = installFetch();
    const flow = createFlowHarness();
    const root = await mount(flow.element);
    await waitFor(() => flow.getTasks()?.createReady === true && flow.getTasks()?.loading === false);

    await act(async () => { auth.emit(AUTH_B); });
    setCurrentAccountKey(ACCOUNT_B);
    await waitFor(() => flow.getTasks()?.createReady === false);
    await act(async () => { auth.emit(AUTH_A); });
    await waitFor(() => flow.getTasks()?.createBlockedReason === 'account-sync');
    assert.match(flow.getTasks().accountContextKey, /:1:.+$/);

    await act(async () => { root.root.findByProps({ id: 'open-create' }).props.onClick(); });
    await waitFor(() => root.root.findAllByType('form').length === 1);
    assert.equal(submitButton(root).props.disabled, true);
    await act(async () => {
      root.root.findAllByType('input')[0].props.onChange({ target: { value: 'new A draft name' } });
      root.root.findByType('textarea').props.onChange({ target: { value: 'new A draft prompt' } });
    });
    await submitForm(root);
    assert.equal(routeFetch.getPostCount(), 0, 'disabled form must not issue POST before new A receipt');
    assert.equal(flow.getDialog().open, true, 'pre-receipt submit must not create or close');
    assert.equal(
      (getDb().prepare('SELECT COUNT(*) AS count FROM cron_tasks').get() as { count: number }).count,
      0,
    );

    setCurrentAccountKey(ACCOUNT_A);
    await act(async () => { auth.emitSync(ACCOUNT_A); });
    await waitFor(() => flow.getTasks()?.createReady === true && submitButton(root).props.disabled === false);
    assert.equal(root.root.findAllByType('input')[0].props.value, 'new A draft name');
    assert.equal(root.root.findByType('textarea').props.value, 'new A draft prompt');
    await submitForm(root);
    await waitFor(() => flow.getDialog().open === false);
    const rows = getDb().prepare('SELECT name, prompt, owner_account_id FROM cron_tasks').all() as Array<{ name: string; prompt: string; owner_account_id: string }>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'new A draft name');
    assert.equal(rows[0].prompt, 'new A draft prompt');
    assert.equal(rows[0].owner_account_id, ACCOUNT_A);
  });

  it('selects late-arriving default agent for create and unbound edit without clobbering manual choice or prompt', async () => {
    installAuth(AUTH_A, INITIAL_SYNC_A);
    installFetch();
    const agentListDeferred = deferred<Array<Record<string, unknown>>>();
    const rawAgents = [
      {
        name: 'agent-default',
        enabled: true,
        isDefault: true,
        config: { title: { zh: '默认专家', en: 'Default Expert' } },
      },
      {
        name: 'agent-other',
        enabled: true,
        isDefault: false,
        config: { title: { zh: '其他专家', en: 'Other Expert' } },
      },
    ];
    (window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.agents = {
      fetch: async (path: string) => {
        if (path.includes('/api/v1/agents/manifest')) {
          return { ok: true, status: 200, data: { success: false } };
        }
        if (path.startsWith('/api/v1/agents')) {
          const agents = await agentListDeferred.promise;
          return { ok: true, status: 200, data: { success: true, data: { agents } } };
        }
        return { ok: false, status: 404, data: null };
      },
    };

    let createdId = '';
    const createRoot = await mount(createElement(CronTaskCreateDialogForm, {
      open: true,
      onOpenChange: noop,
      accountContextKey: 'late-agent-create',
      onSubmit: async (params: CreateCronTaskParams) => {
        createdId = await cronClient.create(params, {
          trustedAccountContext: true,
          expectedAccountKey: ACCOUNT_A,
          checkAccountHeader: true,
        });
      },
    }));
    await waitFor(() => createRoot.root.findByType('textarea')?.props.value === '');
    await act(async () => {
      createRoot.root.findAllByType('input')[0].props.onChange({ target: { value: 'late agent task' } });
      createRoot.root.findByType('textarea').props.onChange({ target: { value: 'typed before agent list arrived' } });
    });
    await act(async () => { agentListDeferred.resolve(rawAgents); });
    await waitFor(() => agentSelect(createRoot).props.value === 'agent-default');
    assert.equal(createRoot.root.findByType('textarea').props.value, 'typed before agent list arrived');

    await act(async () => { agentSelect(createRoot).props.onValueChange('agent-other'); });
    window.dispatchEvent(new Event('agent-activation-changed'));
    await flushAsync();
    assert.equal(agentSelect(createRoot).props.value, 'agent-other');
    assert.equal(createRoot.root.findByType('textarea').props.value, 'typed before agent list arrived');
    await submitForm(createRoot);
    const createRow = getDb().prepare('SELECT agent_id, prompt FROM cron_tasks WHERE id = ?').get(createdId) as { agent_id: string; prompt: string };
    assert.deepEqual(createRow, { agent_id: 'agent-other', prompt: 'typed before agent list arrived' });
    await unmount(createRoot);

    // A fresh unbound edit mount starts with an empty cache and late-agents fetch.
    clearAgentCache();
    let lateEditResolve!: (value: Array<Record<string, unknown>>) => void;
    const secondAgents = new Promise<Array<Record<string, unknown>>>((resolve) => { lateEditResolve = resolve; });
    (window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.agents = {
      fetch: async (path: string) => {
        if (path.includes('/api/v1/agents/manifest')) {
          return { ok: true, status: 200, data: { success: false } };
        }
        if (path.startsWith('/api/v1/agents')) {
          return { ok: true, status: 200, data: { success: true, data: { agents: await secondAgents } } };
        }
        return { ok: false, status: 404, data: null };
      },
    };
    const unboundId = await seedTask('No fixed agent edit', 'original edit prompt');
    const unboundTask = await getTask(unboundId);
    const editRoot = await mount(createElement(CronTaskEditDialogForm, {
      open: true,
      onOpenChange: noop,
      task: unboundTask,
      accountContextKey: ACCOUNT_A,
      onSubmit: async (id, updates) => { await cronClient.update(id, updates); },
    }));
    await waitFor(() => editRoot.root.findByType('textarea')?.props.value === 'original edit prompt');
    await act(async () => {
      editRoot.root.findByType('textarea').props.onChange({ target: { value: 'edit draft before agent list' } });
    });
    await act(async () => { lateEditResolve(rawAgents); });
    await waitFor(() => agentSelect(editRoot).props.value === 'agent-default');
    assert.equal(editRoot.root.findByType('textarea').props.value, 'edit draft before agent list');
    await submitForm(editRoot);
    const editRow = getDb().prepare('SELECT agent_id, prompt FROM cron_tasks WHERE id = ?').get(unboundId) as { agent_id: string; prompt: string };
    assert.deepEqual(editRow, { agent_id: 'agent-default', prompt: 'edit draft before agent list' });
  });

  it('omits provisional catalogue-first model on create/unbound edit until settings confirm and resolves global default at execution', async () => {
    installAuth(AUTH_A, INITIAL_SYNC_A);
    seedExecutableGlobalDefault();

    // 1) Create: catalogue arrives first; submit before settings response.
    clearProviderModelsCache();
    const createModels = deferred<Response>();
    const createOptions = deferred<Response>();
    installFetch({
      models: () => createModels.promise,
      options: () => createOptions.promise,
    });
    let createdId = '';
    const createRoot = await mount(createElement(CronTaskCreateDialogForm, {
      open: true,
      onOpenChange: noop,
      accountContextKey: 'round4-gap-create',
      onSubmit: async (params: CreateCronTaskParams) => {
        createdId = await cronClient.create(params, {
          trustedAccountContext: true,
          expectedAccountKey: ACCOUNT_A,
          checkAccountHeader: true,
        });
      },
    }));
    await act(async () => { createModels.resolve(Response.json({ groups: GROUPS })); });
    await waitFor(() => {
      try { return modelSelect(createRoot).props.value === getCronModelSelectionValue('p1', 's1'); } catch { return false; }
    });
    await act(async () => {
      createRoot.root.findAllByType('input')[0].props.onChange({ target: { value: 'provisional gap create' } });
      createRoot.root.findByType('textarea').props.onChange({ target: { value: 'create draft submitted in settings gap' } });
    });
    await submitForm(createRoot);
    assert.ok(createdId);
    const createStored = readModelTriple(createdId);
    assert.notEqual(createStored.provider_id, 'p1');
    assert.notEqual(createStored.model, 'm1');
    assert.deepEqual(createStored, {
      provider_id: null,
      model: null,
      model_selection_id: null,
      prompt: 'create draft submitted in settings gap',
    });

    await act(async () => { createOptions.resolve(Response.json(DEFAULT_OPTIONS)); });
    await waitFor(() => modelSelect(createRoot).props.value === getCronModelSelectionValue('p2', 's2'));
    const executionCreate = await resolveTaskModel(await getTask(createdId));
    assert.deepEqual(executionCreate, {
      providerId: 'p2',
      model: 'm2',
      modelSelectionId: 's2',
    });
    await unmount(createRoot);

    // 2) Unbound edit: same gap PATCH omits provisional fields, leaves no m1 in SQLite.
    clearProviderModelsCache();
    const editModels = deferred<Response>();
    const editOptions = deferred<Response>();
    const routeFetch = installFetch({
      models: () => editModels.promise,
      options: () => editOptions.promise,
    });
    const unboundId = await seedTask('Unbound gap edit', 'original unbound body');
    const unboundTask = await getTask(unboundId);
    const editRoot = await mount(createElement(CronTaskEditDialogForm, {
      open: true,
      onOpenChange: noop,
      task: unboundTask,
      accountContextKey: ACCOUNT_A,
      onSubmit: async (id, updates) => { await cronClient.update(id, updates); },
    }));
    await act(async () => { editModels.resolve(Response.json({ groups: GROUPS })); });
    await waitFor(() => {
      try { return modelSelect(editRoot).props.value === getCronModelSelectionValue('p1', 's1'); } catch { return false; }
    });
    await act(async () => {
      editRoot.root.findByType('textarea').props.onChange({ target: { value: 'edited body in settings gap' } });
    });
    await submitForm(editRoot);
    const lastPatch = routeFetch.getPatchBodies().at(-1);
    assert.ok(lastPatch);
    assert.equal('model' in lastPatch, false);
    assert.equal('modelSelectionId' in lastPatch, false);
    assert.equal('providerId' in lastPatch, false);
    assert.deepEqual(readModelTriple(unboundId), {
      provider_id: null,
      model: null,
      model_selection_id: null,
      prompt: 'edited body in settings gap',
    });

    await act(async () => { editOptions.resolve(Response.json(DEFAULT_OPTIONS)); });
    await waitFor(() => modelSelect(editRoot).props.value === getCronModelSelectionValue('p2', 's2'));
    assert.equal(editRoot.root.findByType('textarea').props.value, 'edited body in settings gap');
    assert.deepEqual(await resolveTaskModel(await getTask(unboundId)), {
      providerId: 'p2',
      model: 'm2',
      modelSelectionId: 's2',
    });
  });

  it('persists manual or task-bound model triple immediately during the pre-settings gap without losing draft', async () => {
    installAuth(AUTH_A, INITIAL_SYNC_A);
    clearProviderModelsCache();
    const optionsDeferred = deferred<Response>();
    let settingsSettled = false;
    const pendingOptions = () => optionsDeferred.promise.then((response) => {
      settingsSettled = true;
      return response;
    });
    installFetch({ options: pendingOptions });

    const manualIdRef = { id: '' };
    const manualRoot = await mount(createElement(CronTaskCreateDialogForm, {
      open: true,
      onOpenChange: noop,
      accountContextKey: 'round4-manual-gap',
      onSubmit: async (params: CreateCronTaskParams) => {
        manualIdRef.id = await cronClient.create(params, {
          trustedAccountContext: true,
          expectedAccountKey: ACCOUNT_A,
          checkAccountHeader: true,
        });
      },
    }));
    await waitFor(() => {
      try { return modelSelect(manualRoot).props.value === getCronModelSelectionValue('p1', 's1'); } catch { return false; }
    });
    await act(async () => {
      modelSelect(manualRoot).props.onValueChange(
        getCronModelSelectionValue('p1', 'manual-selection'),
      );
      manualRoot.root.findAllByType('input')[0].props.onChange({ target: { value: 'manual before settings' } });
      manualRoot.root.findByType('textarea').props.onChange({ target: { value: 'manual draft before settings' } });
    });
    await submitForm(manualRoot);
    assert.equal(settingsSettled, false);
    assert.ok(manualIdRef.id);
    assert.deepEqual(readModelTriple(manualIdRef.id), {
      provider_id: 'p1',
      model: 'manual-model',
      model_selection_id: 'manual-selection',
      prompt: 'manual draft before settings',
    });
    assert.equal(manualRoot.root.findByType('textarea').props.value, 'manual draft before settings');
    await unmount(manualRoot);

    clearProviderModelsCache();
    const routeFetch = installFetch({ options: pendingOptions });
    const boundId = await seedTask('Bound gap edit', 'original bound prompt', {
      providerId: 'p2', model: 'm2', modelSelectionId: 's2',
    }, 'agent-bound');
    const boundTask = await getTask(boundId);
    const editRoot = await mount(createElement(CronTaskEditDialogForm, {
      open: true,
      onOpenChange: noop,
      task: boundTask,
      accountContextKey: ACCOUNT_A,
      onSubmit: async (id, updates) => { await cronClient.update(id, updates); },
    }));
    await waitFor(() => {
      try { return modelSelect(editRoot).props.value === getCronModelSelectionValue('p2', 's2'); } catch { return false; }
    });
    await act(async () => {
      editRoot.root.findByType('textarea').props.onChange({ target: { value: 'bound prompt edited in settings gap' } });
    });
    await submitForm(editRoot);
    assert.equal(settingsSettled, false);
    assert.deepEqual(readModelTriple(boundId), {
      ...M2_TRIPLE,
      prompt: 'bound prompt edited in settings gap',
    });
    const patch = routeFetch.getPatchBodies().at(-1) as Record<string, unknown>;
    assert.equal(patch.model, 'm2');
    assert.equal(patch.modelSelectionId, 's2');
    assert.equal(patch.providerId, 'p2');
    assert.equal(patch.agentId, 'agent-bound');
    assert.equal(editRoot.root.findByType('textarea').props.value, 'bound prompt edited in settings gap');
    await unmount(editRoot);
    await act(async () => { optionsDeferred.resolve(Response.json(DEFAULT_OPTIONS)); });
    await optionsDeferred.promise;
  });

  it('preserves explicit bound modelSelectionId instead of swapping to same-named catalogue variant', async () => {
    installAuth(AUTH_A, INITIAL_SYNC_A);
    installFetch();
    const boundId = await seedTask('Variant bound task', 'original variant prompt', {
      providerId: 'p1',
      model: 'm1',
      modelSelectionId: 'sel-variant',
    });
    const task = await getTask(boundId);
    const routeFetch = installFetch();
    const root = await mount(createElement(CronTaskEditDialogForm, {
      open: true,
      onOpenChange: noop,
      task,
      accountContextKey: ACCOUNT_A,
      onSubmit: async (id, updates) => { await cronClient.update(id, updates); },
    }));
    await waitFor(() => root.root.findByType('textarea')?.props.value === 'original variant prompt');
    assert.equal(modelSelect(root).props.value, getCronModelSelectionValue('p1', 'sel-variant'));
    const binding = { providerId: 'p1', model: 'm1', modelSelectionId: 'sel-variant' };
    const selected = { providerId: 'p1', model: 'm1', selectionId: 'sel-variant' };
    const fallback = getCronBoundModelFallbackOption(
      GROUPS,
      selected,
      binding,
      translate('zh', 'cron.modelUnavailableInCatalog'),
    );
    assert.deepEqual(fallback, {
      value: getCronModelSelectionValue('p1', 'sel-variant'),
      label: 'Provider 1 / m1 / sel-variant (目录中不可用)',
    });
    assert.equal(
      getCronBoundModelFallbackOption(GROUPS, selected, binding, translate('en', 'cron.modelUnavailableInCatalog'))?.label,
      'Provider 1 / m1 / sel-variant (Unavailable in catalog)',
    );
    assert.ok(root.root.findAllByType('p').some((node) => node.children.join('') === translate('en', 'cron.modelUnavailableInCatalog')));
    // Once the catalogue contains the exact bound variant, no fallback is needed.
    assert.equal(getCronBoundModelFallbackOption([
      ...GROUPS,
      {
        provider_id: 'p1',
        provider_name: 'Provider 1',
        models: [{ value: 'm1', label: 'M1 bound variant', selectionId: 'sel-variant' }],
      },
    ], selected, binding, translate('zh', 'cron.modelUnavailableInCatalog')), null);
    await act(async () => {
      root.root.findByType('textarea').props.onChange({ target: { value: 'copy prompt body only' } });
    });
    await submitForm(root);
    const patch = routeFetch.getPatchBodies().at(-1) as Record<string, unknown>;
    assert.equal(patch.providerId, 'p1');
    assert.equal(patch.model, 'm1');
    assert.equal(patch.modelSelectionId, 'sel-variant');
    assert.deepEqual(readModelTriple(boundId), {
      provider_id: 'p1',
      model: 'm1',
      model_selection_id: 'sel-variant',
      prompt: 'copy prompt body only',
    });
  });

  it('keeps bound agent a1 visible and explicitly submitted before/after agent list and activation states load', async () => {
    installAuth(AUTH_A, INITIAL_SYNC_A);
    clearAgentCache();
    const statesDeferred = deferred<Response>();
    installFetch({ states: () => statesDeferred.promise });
    const agentListDeferred = deferred<Array<Record<string, unknown>>>();
    let listCalls = 0;
    const rawAgents = [
      {
        name: 'agent-a1',
        enabled: true,
        isDefault: false,
        config: { title: { zh: '专家 A1', en: 'Expert A1' } },
      },
      {
        name: 'agent-default',
        enabled: true,
        isDefault: true,
        config: { title: { zh: '默认专家', en: 'Default Expert' } },
      },
    ];
    (window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.agents = {
      fetch: async (path: string) => {
        if (path.includes('/api/v1/agents/manifest')) {
          return { ok: true, status: 200, data: { success: false } };
        }
        if (path.startsWith('/api/v1/agents')) {
          listCalls += 1;
          return { ok: true, status: 200, data: { success: true, data: { agents: await agentListDeferred.promise } } };
        }
        return { ok: false, status: 404, data: null };
      },
    };

    const boundId = await seedTask('Bound a1 task', 'original a1 prompt', undefined, 'agent-a1');
    const task = await getTask(boundId);
    const submittedAgentIds: Array<string | undefined> = [];
    const routeFetch = installFetch({ states: () => statesDeferred.promise });
    const root = await mount(createElement(CronTaskEditDialogForm, {
      open: true,
      onOpenChange: noop,
      task,
      accountContextKey: ACCOUNT_A,
      onSubmit: async (id, updates) => {
        submittedAgentIds.push(updates.agentId);
        await cronClient.update(id, updates);
      },
    }));
    await waitFor(() => listCalls > 0 && root.root.findByType('textarea')?.props.value === 'original a1 prompt');
    const mappedLoaded = rawAgents.map((agent) => ({
      ...agent,
      id: String(agent.name),
    }));
    assert.equal(agentSelect(root).props.value, 'agent-a1');
    assert.deepEqual(getCronAgentSelectOptions([], [], String(agentSelect(root).props.value), (title: { en: string }) => title.en), [
      { id: 'agent-a1', label: 'agent-a1' },
    ]);

    await act(async () => {
      root.root.findByType('textarea').props.onChange({ target: { value: 'a1 draft while agent list pending' } });
    });
    await submitForm(root);
    assert.deepEqual(submittedAgentIds, ['agent-a1']);
    assert.equal((routeFetch.getPatchBodies().at(-1) as Record<string, unknown>).agentId, 'agent-a1');
    assert.equal(
      (getDb().prepare('SELECT agent_id FROM cron_tasks WHERE id = ?').get(boundId) as { agent_id: string }).agent_id,
      'agent-a1',
    );

    // Expert list arrives before activation states: fallback label comes from loaded agent record.
    await act(async () => { agentListDeferred.resolve(rawAgents); });
    await flushAsync();
    assert.equal(agentSelect(root).props.value, 'agent-a1');
    assert.deepEqual(getCronAgentSelectOptions([], mappedLoaded, 'agent-a1', (title) => title.en), [
      { id: 'agent-a1', label: 'Expert A1' },
    ]);
    assert.equal(root.root.findByType('textarea').props.value, 'a1 draft while agent list pending');

    await act(async () => {
      statesDeferred.resolve(Response.json({ states: { 'agent-a1': true, 'agent-default': true } }));
    });
    await flushAsync();
    assert.equal(agentSelect(root).props.value, 'agent-a1');
    assert.deepEqual(getCronAgentSelectOptions(mappedLoaded.slice(0, 1), mappedLoaded, 'agent-a1', (title) => title.en), [
      { id: 'agent-a1', label: 'Expert A1' },
    ]);
    await submitForm(root);
    assert.deepEqual(submittedAgentIds, ['agent-a1', 'agent-a1']);
    assert.equal((routeFetch.getPatchBodies().at(-1) as Record<string, unknown>).agentId, 'agent-a1');
  });

  it('drops a withheld old-A snapshot released after mount-time A→B→A and unlocks on new A receipt with draft kept', async () => {
    const snapshotGate = deferred<AuthAccountSyncStateSnapshot>();
    let snapshotReadStarted = false;
    const auth = createSnapshotAuth(AUTH_A, () => {
      snapshotReadStarted = true;
      return snapshotGate.promise;
    });
    const routeFetch = installFetch();
    const flow = createFlowHarness();
    const root = await mount(flow.element);
    await waitFor(() => snapshotReadStarted);

    await act(async () => { auth.emit(AUTH_B); });
    setCurrentAccountKey(ACCOUNT_B);
    await act(async () => { auth.emit(AUTH_A); });
    setCurrentAccountKey(ACCOUNT_A);
    await waitFor(() => flow.getAccount().ready === true && flow.getTasks()?.createBlockedReason === 'account-sync');

    await act(async () => { root.root.findByProps({ id: 'open-create' }).props.onClick(); });
    await waitFor(() => root.root.findAllByType('form').length === 1);
    await act(async () => {
      root.root.findAllByType('input')[0].props.onChange({ target: { value: 'mount switch draft' } });
      root.root.findByType('textarea').props.onChange({ target: { value: 'mount switch prompt draft' } });
    });

    await act(async () => {
      snapshotGate.resolve({ revision: 1, latest: INITIAL_SYNC_A, latestRequestSeq: 1 });
      await snapshotGate.promise;
    });
    await flushAsync();
    assert.equal(flow.getAccount().syncSettled, false);
    assert.equal(flow.getAccount().syncMatchesAccount, false);
    assert.equal(flow.getTasks().createReady, false);
    assert.equal(submitButton(root).props.disabled, true);
    await submitForm(root);
    assert.equal(routeFetch.getPostCount(), 0);

    await act(async () => { auth.emitSync(ACCOUNT_A); });
    await waitFor(() => flow.getTasks()?.createReady === true && submitButton(root).props.disabled === false);
    assert.equal(flow.getAccount().syncSettled, true);
    assert.equal(root.root.findAllByType('input')[0].props.value, 'mount switch draft');
    assert.equal(root.root.findByType('textarea').props.value, 'mount switch prompt draft');
    await submitForm(root);
    await waitFor(() => flow.getDialog().open === false);
    assert.equal(routeFetch.getPostCount(), 1);
  });

  it('rejects old-A snapshot after immediate remount following A→B→A until a fresh sync receipt', async () => {
    let snapshotResult: AuthAccountSyncStateSnapshot = {
      revision: 1,
      latest: INITIAL_SYNC_A,
      latestRequestSeq: 1,
    };
    const auth = createSnapshotAuth(AUTH_A, async () => snapshotResult);
    const routeFetch = installFetch();
    const firstFlow = createFlowHarness();
    const firstRoot = await mount(firstFlow.element);
    await waitFor(() => firstFlow.getTasks()?.createReady === true);

    await act(async () => { auth.emit(AUTH_B); });
    await act(async () => { auth.emit(AUTH_A); });
    const latestRequestSeq = auth.getLatestRequestSeq();
    assert.ok(latestRequestSeq > INITIAL_SYNC_A.requestSeq);
    await unmount(firstRoot);

    // Simulate Electron main returning last settled receipt while seq 3 sync is still in flight.
    snapshotResult = {
      revision: 1,
      latest: INITIAL_SYNC_A,
      latestRequestSeq,
    };
    installWindow(auth.auth);
    const remountFlow = createFlowHarness();
    const remountRoot = await mount(remountFlow.element);
    await waitFor(() => remountFlow.getAccount().ready === true && remountFlow.getTasks()?.loading === false);
    await act(async () => { remountRoot.root.findByProps({ id: 'open-create' }).props.onClick(); });
    await waitFor(() => remountRoot.root.findAllByType('form').length === 1);
    await act(async () => {
      remountRoot.root.findAllByType('input')[0].props.onChange({ target: { value: 'remount new A draft' } });
      remountRoot.root.findByType('textarea').props.onChange({ target: { value: 'remount new A prompt' } });
    });
    await flushAsync();
    assert.equal(remountFlow.getAccount().syncSettled, false);
    assert.equal(remountFlow.getAccount().syncMatchesAccount, false);
    assert.equal(remountFlow.getTasks().createReady, false);
    assert.equal(submitButton(remountRoot).props.disabled, true);
    await submitForm(remountRoot);
    assert.equal(routeFetch.getPostCount(), 0);

    await act(async () => { auth.emitSync(ACCOUNT_A); });
    await waitFor(() => remountFlow.getTasks()?.createReady === true && submitButton(remountRoot).props.disabled === false);
    assert.equal(remountFlow.getAccount().syncSettled, true);
    assert.equal(remountRoot.root.findAllByType('input')[0].props.value, 'remount new A draft');
    assert.equal(remountRoot.root.findByType('textarea').props.value, 'remount new A prompt');
  });

});
