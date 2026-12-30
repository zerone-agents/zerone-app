import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { AuthAccountSyncSettled, AuthState } from '@/types';
import { closeDb, getDb, setCurrentAccountKey } from '@/lib/db';
import { CronService } from '@/lib/cron/cron-service';
import { CronRuntime } from '@/lib/cron/cron-runtime';
import { CronTaskCreateDialogForm } from '@/components/cron/CronTaskCreateDialog';
import { I18nContext } from '@/components/layout/I18nProvider';
import { AppRouterContext } from '@/hooks/useAppRouter';
import { useCronCreateDialog } from '@/hooks/useCronCreateDialog';
import { useCronTasks } from '@/hooks/useCronTasks';
import { translate } from '@/i18n';
import {
  CRON_ACCOUNT_KEY_HEADER,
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

async function waitFor(check: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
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

function installCronRouteFetch() {
  let postCount = 0;
  const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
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
      const route = await import('@/app/api/cron/route');
      return route.PATCH(makeNextRequest('http://localhost/api/cron', {
        method: 'PATCH',
        headers: init?.headers as HeadersInit,
        body: init?.body as BodyInit,
      }));
    }
    if (url.includes('/api/providers/models')) return Response.json({ groups: [] });
    if (url.includes('/api/providers/options')) return Response.json({ options: {} });
    if (url.includes('/api/providers/sync')) return Response.json({ ok: true });
    if (url.includes('/api/agents/activation-states')) return Response.json({ states: {} });
    if (url.includes('/api/agents')) return Response.json({ agents: [] });
    if (url.includes('/api/skills')) return Response.json({ skills: [] });
    return Response.json({});
  }) as typeof fetch;
  globalThis.fetch = fetchMock;
  return { getPostCount: () => postCount };
}

function createFlowHarness() {
  let latestTasks!: ReturnType<typeof useCronTasks>;
  let latestDialog!: ReturnType<typeof useCronCreateDialog>;
  function Harness() {
    const tasks = useCronTasks();
    const createDialog = useCronCreateDialog(tasks.accountContextKey);
    useEffect(() => {
      latestTasks = tasks;
      latestDialog = createDialog;
    }, [tasks, createDialog]);
    const reason = tasks.createReady
      ? null
      : translate('en', tasks.createBlockedReason === 'signed-out' ? 'cron.createSignedOutHint' : 'cron.createSyncPendingHint');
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
        disabledReason: reason,
        accountContextKey: tasks.accountContextKey,
      }) : null,
    );
  }
  return {
    element: createElement(Harness),
    getTasks: () => latestTasks,
    getDialog: () => latestDialog,
  };
}

function submitButton(root: ReactTestRenderer) {
  return root.root.findAll((node) => node.type === 'button' && node.props.type === 'submit')[0];
}

async function fillCreateDraft(root: ReactTestRenderer, name: string, prompt: string) {
  const input = root.root.findAllByType('input')[0];
  const textarea = root.root.findByType('textarea');
  await act(async () => {
    input.props.onChange({ target: { value: name } });
    textarea.props.onChange({ target: { value: prompt } });
  });
}

describe('Cron create account-sync gate (real UI + isolated SQLite route)', () => {
  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-cron-create-ui-'));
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

  it('blocks create while A→B sync is unsettled, then creates as B after settle and keeps draft on server rejection', async () => {
    const auth = installAuth(AUTH_A, INITIAL_SYNC_A);
    const routeFetch = installCronRouteFetch();
    const flow = createFlowHarness();
    let root!: ReactTestRenderer;
    await act(async () => { root = create(withProviders(flow.element)); });
    roots.push(root);
    await waitFor(() => flow.getTasks()?.createReady === true && flow.getTasks()?.loading === false);

    // Auth switches to B immediately, but server sync has not settled yet.
    await act(async () => { auth.emit(AUTH_B); });
    await waitFor(() => flow.getTasks()?.createReady === false);
    await act(async () => { root.root.findByProps({ id: 'open-create' }).props.onClick(); });
    await waitFor(() => root.root.findAllByType('form').length === 1);
    assert.equal(submitButton(root).props.disabled, true);
    const disabledHint = root.root.findByProps({ role: 'status' });
    assert.equal(disabledHint.children.join(''), translate('en', 'cron.createSyncPendingHint'));
    await fillCreateDraft(root, 'B delayed create', 'created after B sync settles');
    const postsBefore = routeFetch.getPostCount();
    await act(async () => {
      await root.root.findByType('form').props.onSubmit({ preventDefault: noop });
    });
    assert.equal(routeFetch.getPostCount(), postsBefore, 'disabled submit must not call POST');
    assert.equal(flow.getDialog().open, true);
    assert.equal(root.root.findAllByType('input')[0].props.value, 'B delayed create');

    // Sync settles for B: button re-enables automatically and keeps the draft.
    setCurrentAccountKey(ACCOUNT_B);
    await act(async () => { auth.emitSync(ACCOUNT_B); });
    await waitFor(() => flow.getTasks()?.createReady === true);
    assert.equal(submitButton(root).props.disabled, false);
    await act(async () => {
      await root.root.findByType('form').props.onSubmit({ preventDefault: noop });
    });
    await waitFor(() => flow.getDialog().open === false);
    const rowsAfterB = getDb().prepare('SELECT id, name, owner_account_id FROM cron_tasks ORDER BY created_at ASC').all() as Array<{ id: string; name: string; owner_account_id: string }>;
    assert.equal(rowsAfterB.length, 1);
    assert.equal(rowsAfterB[0].name, 'B delayed create');
    assert.equal(rowsAfterB[0].owner_account_id, ACCOUNT_B);

    // Same-account server mismatch rejection keeps dialog and draft, creates nothing.
    await act(async () => { root.root.findByProps({ id: 'open-create' }).props.onClick(); });
    await waitFor(() => root.root.findAllByType('form').length === 1);
    await fillCreateDraft(root, 'rejected draft', 'must stay after server context mismatch');
    setCurrentAccountKey(ACCOUNT_A);
    await act(async () => {
      await root.root.findByType('form').props.onSubmit({ preventDefault: noop });
    });
    await waitFor(() => root.root.findAllByProps({ role: 'alert' }).length === 1);
    assert.equal(
      root.root.findByProps({ role: 'alert' }).children.join(''),
      translate('en', 'cron.errorAccountContextMismatch'),
    );
    assert.equal(flow.getDialog().open, true);
    assert.equal(root.root.findAllByType('input')[0].props.value, 'rejected draft');
    assert.equal(root.root.findByType('textarea').props.value, 'must stay after server context mismatch');
    assert.equal(
      (getDb().prepare('SELECT COUNT(*) AS count FROM cron_tasks').get() as { count: number }).count,
      1,
      'rejected POST must not create a shared or A-owned task',
    );

    // Restoring server context lets the same retained draft succeed as B.
    setCurrentAccountKey(ACCOUNT_B);
    await act(async () => {
      await root.root.findByType('form').props.onSubmit({ preventDefault: noop });
    });
    await waitFor(() => flow.getDialog().open === false);
    const allRows = getDb().prepare('SELECT name, owner_account_id FROM cron_tasks ORDER BY created_at ASC').all() as Array<{ name: string; owner_account_id: string }>;
    assert.equal(allRows.length, 2);
    assert.equal(allRows[1].name, 'rejected draft');
    assert.equal(allRows[1].owner_account_id, ACCOUNT_B);
  });

  it('keeps no-desktop-bridge local browser mode creatable with legacy shared semantics', async () => {
    installWindow();
    setCurrentAccountKey(null);
    const routeFetch = installCronRouteFetch();
    const flow = createFlowHarness();
    let root!: ReactTestRenderer;
    await act(async () => { root = create(withProviders(flow.element)); });
    roots.push(root);
    await waitFor(() => flow.getTasks()?.createReady === true && flow.getTasks()?.loading === false);
    assert.equal(flow.getTasks().createBlockedReason, null);
    await act(async () => { root.root.findByProps({ id: 'open-create' }).props.onClick(); });
    await waitFor(() => root.root.findAllByType('form').length === 1);
    assert.equal(submitButton(root).props.disabled, false);
    await fillCreateDraft(root, 'local browser task', 'no bridge prompt');
    await act(async () => {
      await root.root.findByType('form').props.onSubmit({ preventDefault: noop });
    });
    await waitFor(() => flow.getDialog().open === false);
    assert.equal(routeFetch.getPostCount(), 1);
    const row = getDb().prepare('SELECT name, owner_account_id FROM cron_tasks').get() as { name: string; owner_account_id: string | null };
    assert.equal(row.name, 'local browser task');
    assert.equal(row.owner_account_id, null);
  });

  it('rejects a create response whose account key mismatches the initiating context', async () => {
    installAuth(AUTH_B, {
      revision: 1,
      requestSeq: 1,
      accountKey: ACCOUNT_B,
      verified: true,
      ok: true,
      applied: true,
      status: 200,
    });
    setCurrentAccountKey(ACCOUNT_B);
    let posts = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      if (url === '/api/cron' && method === 'GET') {
        return Response.json([], { headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_B) } });
      }
      if (url === '/api/cron' && method === 'POST') {
        posts += 1;
        return Response.json({ id: 'forged-task' }, {
          headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_A) },
        });
      }
      if (url.includes('/api/providers/models')) return Response.json({ groups: [] });
      if (url.includes('/api/providers/options')) return Response.json({ options: {} });
      if (url.includes('/api/agents/activation-states')) return Response.json({ states: {} });
      if (url.includes('/api/agents')) return Response.json({ agents: [] });
      return Response.json({});
    }) as typeof fetch;
    const flow = createFlowHarness();
    let root!: ReactTestRenderer;
    await act(async () => { root = create(withProviders(flow.element)); });
    roots.push(root);
    await waitFor(() => flow.getTasks()?.createReady === true && flow.getTasks()?.loading === false);
    await act(async () => { root.root.findByProps({ id: 'open-create' }).props.onClick(); });
    await waitFor(() => root.root.findAllByType('form').length === 1);
    await fillCreateDraft(root, 'forged response draft', 'keep this draft');
    await act(async () => {
      await root.root.findByType('form').props.onSubmit({ preventDefault: noop });
    });
    await waitFor(() => root.root.findAllByProps({ role: 'alert' }).length === 1);
    assert.equal(posts, 1);
    assert.equal(
      root.root.findByProps({ role: 'alert' }).children.join(''),
      translate('en', 'cron.errorAccountContextMismatch'),
    );
    assert.equal(flow.getDialog().open, true);
    assert.equal(root.root.findAllByType('input')[0].props.value, 'forged response draft');
    assert.equal(root.root.findByType('textarea').props.value, 'keep this draft');
    assert.equal(flow.getTasks().tasks.length, 0);
  });
});
