import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import ts from 'typescript';
import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useCronTasks } from '@/hooks/useCronTasks';
import { CRON_ACCOUNT_KEY_HEADER, encodeCronAccountHeader } from '@/lib/cron/account-visibility';
import type { AuthAccountSyncSettled, AuthAccountSyncStateSnapshot, AuthState, CronTask } from '@/types';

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

const AUTH_SIGNED_OUT: AuthState = {
  status: 'signed_out',
  reason: 'no_session',
};

const TASK_A: CronTask = {
  id: 'task-a',
  name: 'Account A Task',
  cron: '0 9 * * *',
  prompt: 'run a',
  createdAt: 1,
  ownerSessionId: 'session-a',
  ownerAccountId: ACCOUNT_A,
};

function compileMainAccountSyncSlice() {
  const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/main.ts'), 'utf8');
  const start = mainSrc.indexOf('interface TrustedAccountSyncResult');
  const end = mainSrc.indexOf('function markServerServiceReady');
  assert.ok(start >= 0 && end > start, 'account sync slice must exist in electron/main.ts');
  return ts.transpileModule(
    `${mainSrc.slice(start, end)}\nreturn { ACCOUNT_SYNC_REQUEST_TIMEOUT_MS, SERVICE_READY_SYNC_RETRY_DELAYS_MS, postTrustedAccountSync, syncTrustedAccountToServer, syncTrustedAccountForServiceReady, retryTrustedAccountSync, getAccountSyncStateSnapshot };`,
    {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    },
  ).outputText;
}

interface SyncApi {
  ACCOUNT_SYNC_REQUEST_TIMEOUT_MS: number;
  SERVICE_READY_SYNC_RETRY_DELAYS_MS: readonly number[];
  postTrustedAccountSync: (accountKey: string | null, metadata: { launchId: string; serviceId: string; seq: number }) => Promise<unknown>;
  syncTrustedAccountToServer: (state: AuthState) => Promise<unknown>;
  syncTrustedAccountForServiceReady: (options?: { retryDelaysMs?: readonly number[]; sleep?: (ms: number) => Promise<void> }) => Promise<void>;
  retryTrustedAccountSync: () => Promise<AuthAccountSyncStateSnapshot>;
  getAccountSyncStateSnapshot: () => AuthAccountSyncStateSnapshot;
}

function instantiateSyncApi(options: {
  port: number;
  httpModule: typeof http;
  isDev?: boolean;
  initialAuth?: AuthState;
}) {
  const compiled = compileMainAccountSyncSlice();
  const settledEvents: AuthAccountSyncSettled[] = [];
  const errors: unknown[][] = [];
  const harness = new Function('require', 'Buffer', 'console', `
    let serverPort = ${options.port};
    const isDev = ${Boolean(options.isDev)};
    const cronShutdownToken = 'test-cron-token';
    const accountSyncLaunchId = '0000000000001-test-launch';
    let accountSyncSeq = 0;
    let accountSyncServiceEpoch = 1;
    let activeAccountSyncServiceEpoch = 1;
    let latestAccountSyncRequestedSeq = 0;
    let authState = ${JSON.stringify(options.initialAuth ?? AUTH_A)};
    function getAuthState() { return authState; }
    function setAuthState(next) { authState = next; }
    function setServiceEpoch(next) { activeAccountSyncServiceEpoch = next; }
    const mainWindow = {
      isDestroyed: () => false,
      webContents: {
        send: (channel, payload) => {
          if (channel === 'auth:account-sync-settled') __settledEvents.push(payload);
        },
      },
    };
    const __settledEvents = [];
    const api = (function() { ${compiled} })();
    return { api, setAuthState, setServiceEpoch, __settledEvents };
  `) as (
    req: (name: string) => unknown,
    buf: typeof Buffer,
    con: Pick<Console, 'error' | 'warn' | 'log'>,
  ) => {
    api: SyncApi;
    setAuthState: (next: AuthState) => void;
    setServiceEpoch: (next: number) => void;
    __settledEvents: AuthAccountSyncSettled[];
  };

  const created = harness(
    (name: string) => {
      if (name === 'http') return options.httpModule;
      throw new Error(`Unexpected require: ${name}`);
    },
    Buffer,
    {
      error: (...args: unknown[]) => { errors.push(args); },
      warn: () => undefined,
      log: () => undefined,
    },
  );
  settledEvents.push(...created.__settledEvents);
  return {
    api: created.api,
    setAuthState: created.setAuthState,
    setServiceEpoch: created.setServiceEpoch,
    settledEvents: created.__settledEvents,
    errors,
  };
}

describe('Electron account sync packaged timeout and bounded retry (#326)', () => {
  it('uses >= 15s request timeout in packaged mode (isDev = false) and wires zero-arg IPC bridge', () => {
    const { api } = instantiateSyncApi({ port: 12345, httpModule: http, isDev: false });
    assert.ok(api.ACCOUNT_SYNC_REQUEST_TIMEOUT_MS >= 15_000);
    assert.ok(api.SERVICE_READY_SYNC_RETRY_DELAYS_MS.length >= 2);
    for (const delay of api.SERVICE_READY_SYNC_RETRY_DELAYS_MS) {
      assert.ok(delay > 0 && delay <= 10_000);
    }

    const mainSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/main.ts'), 'utf8');
    const preloadSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/preload.ts'), 'utf8');
    const typesSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/types/electron.d.ts'), 'utf8');
    assert.match(mainSrc, /ipcMain\.handle\('auth:retry-account-sync', \(\) => retryTrustedAccountSync\(\)\)/);
    assert.match(preloadSrc, /retryAccountSync: \(\) => ipcRenderer\.invoke\('auth:retry-account-sync'\)/);
    assert.match(typesSrc, /retryAccountSync\?: \(\) => Promise<import\('\.\/index'\)\.AuthAccountSyncStateSnapshot>/);
  });

  it('passes >= 15s timeout to http.request when isDev = false', async () => {
    let observedTimeout: number | undefined;
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += String(chunk); });
      req.on('end', () => {
        const body = JSON.parse(raw) as { accountKey: string | null; seq: number; launchId: string; serviceId: string };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, applied: true, ...body }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const wrappedHttp = Object.create(http) as typeof http;
    wrappedHttp.request = ((...args: Parameters<typeof http.request>) => {
      const req = http.request(...args);
      const origSetTimeout = req.setTimeout.bind(req);
      req.setTimeout = ((msecs: number, cb?: () => void) => {
        observedTimeout = msecs;
        return origSetTimeout(msecs, cb);
      }) as typeof req.setTimeout;
      return req;
    }) as typeof http.request;

    try {
      const { api } = instantiateSyncApi({ port: address.port, httpModule: wrappedHttp, isDev: false });
      await api.syncTrustedAccountForServiceReady({ retryDelaysMs: [1, 2], sleep: async () => undefined });
      assert.equal(observedTimeout, api.ACCOUNT_SYNC_REQUEST_TIMEOUT_MS);
      assert.ok((observedTimeout ?? 0) >= 15_000);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it('recovers via bounded backoff retries after transient 503 startup failures', async () => {
    const requests: Array<{ accountKey: string | null; seq: number }> = [];
    let accountAttempts = 0;
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += String(chunk); });
      req.on('end', () => {
        const body = JSON.parse(raw) as { accountKey: string | null; seq: number; launchId: string; serviceId: string };
        requests.push({ accountKey: body.accountKey, seq: body.seq });
        if (body.accountKey === null) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, applied: true, ...body }));
          return;
        }
        accountAttempts += 1;
        if (accountAttempts <= 2) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, applied: true, ...body }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');

    try {
      const sleeps: number[] = [];
      const { api, errors } = instantiateSyncApi({ port: address.port, httpModule: http, isDev: false });
      await api.syncTrustedAccountForServiceReady({
        retryDelaysMs: [10, 20, 40],
        sleep: async (ms) => { sleeps.push(ms); },
      });
      assert.deepEqual(sleeps, [10, 20]);
      assert.deepEqual(
        requests.map((r) => r.accountKey),
        [ACCOUNT_A, null, ACCOUNT_A, null, ACCOUNT_A],
        'each failed attempt blocks null before retrying with fresh seq',
      );
      for (let i = 1; i < requests.length; i++) {
        assert.ok(requests[i].seq > requests[i - 1].seq);
      }
      assert.equal(errors.length, 0);
      assert.equal(api.getAccountSyncStateSnapshot().latest?.verified, true);
      assert.equal(api.getAccountSyncStateSnapshot().latest?.accountKey, ACCOUNT_A);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it('stops after bounded retries and keeps dispatch blocked when server stays down', async () => {
    const requests: Array<{ accountKey: string | null; seq: number }> = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += String(chunk); });
      req.on('end', () => {
        const body = JSON.parse(raw) as { accountKey: string | null; seq: number; launchId: string; serviceId: string };
        requests.push({ accountKey: body.accountKey, seq: body.seq });
        if (body.accountKey === null) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, applied: true, ...body }));
          return;
        }
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');

    try {
      const sleeps: number[] = [];
      const { api, errors } = instantiateSyncApi({ port: address.port, httpModule: http, isDev: false });
      await api.syncTrustedAccountForServiceReady({
        retryDelaysMs: [5, 10],
        sleep: async (ms) => { sleeps.push(ms); },
      });
      assert.deepEqual(sleeps, [5, 10]);
      assert.deepEqual(
        requests.map((r) => r.accountKey),
        [ACCOUNT_A, null, ACCOUNT_A, null, ACCOUNT_A, null],
      );
      assert.equal(errors.length, 1);
      assert.equal(api.getAccountSyncStateSnapshot().latest?.accountKey, null);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it('aborts retry loop if service epoch advances during backoff', async () => {
    let accountAttempts = 0;
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += String(chunk); });
      req.on('end', () => {
        const body = JSON.parse(raw) as { accountKey: string | null; seq: number; launchId: string; serviceId: string };
        if (body.accountKey !== null) accountAttempts += 1;
        res.writeHead(body.accountKey === null ? 200 : 503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: body.accountKey === null, applied: body.accountKey === null, ...body }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');

    try {
      const { api, setServiceEpoch } = instantiateSyncApi({ port: address.port, httpModule: http, isDev: false });
      await api.syncTrustedAccountForServiceReady({
        retryDelaysMs: [5, 10, 20],
        sleep: async () => { setServiceEpoch(2); },
      });
      assert.equal(accountAttempts, 1, 'superseded epoch must not issue further retries');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  it('retryTrustedAccountSync is single-flight, fail-closed when signed out, and protects against out-of-order account switches', async () => {
    const requests: Array<{ accountKey: string | null; seq: number }> = [];
    let releaseFirst!: () => void;
    let firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += String(chunk); });
      req.on('end', async () => {
        const body = JSON.parse(raw) as { accountKey: string | null; seq: number; launchId: string; serviceId: string };
        requests.push({ accountKey: body.accountKey, seq: body.seq });
        if (requests.length === 1) await firstGate;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, applied: true, ...body }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');

    try {
      // 1. Concurrent retry calls share a single HTTP request (single-flight).
      const authed = instantiateSyncApi({ port: address.port, httpModule: http, initialAuth: AUTH_A });
      const p1 = authed.api.retryTrustedAccountSync();
      const p2 = authed.api.retryTrustedAccountSync();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(requests.length, 1, 'concurrent manual retries must be single-flight');
      releaseFirst();
      const [s1, s2] = await Promise.all([p1, p2]);
      assert.equal(s1.latest?.accountKey, ACCOUNT_A);
      assert.equal(s1.latest?.verified, true);
      assert.deepEqual(s1, s2);

      // 2. Signed-out main state stays fail-closed (sends null, never an account key).
      requests.length = 0;
      firstGate = Promise.resolve();
      const signedOut = instantiateSyncApi({ port: address.port, httpModule: http, initialAuth: AUTH_SIGNED_OUT });
      const signedOutSnap = await signedOut.api.retryTrustedAccountSync();
      assert.deepEqual(requests.map((r) => r.accountKey), [null]);
      assert.equal(signedOutSnap.latest?.accountKey, null);
      assert.equal(signedOutSnap.latest?.verified, true);

      // 3. Out-of-order account switch during in-flight retry must not be overwritten by old receipt.
      requests.length = 0;
      firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
      const switching = instantiateSyncApi({ port: address.port, httpModule: http, initialAuth: AUTH_A });
      const retryPromise = switching.api.retryTrustedAccountSync();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const authB: AuthState = {
        status: 'authenticated',
        user: { ...AUTH_A.user, id: 'user-b', tenant_id: 'tenant-b' },
      };
      switching.setAuthState(authB);
      await switching.api.syncTrustedAccountToServer(authB);
      releaseFirst();
      await retryPromise;
      assert.equal(
        switching.api.getAccountSyncStateSnapshot().latest?.accountKey,
        ACCOUNT_B,
        'stale retry receipt for A must not overwrite B',
      );
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });
});

describe('useCronTasks UI Retry IPC re-sync (#326)', () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalFetch = globalThis.fetch;
  const roots: ReactTestRenderer[] = [];

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(async () => {
    for (const root of roots.splice(0)) {
      await act(async () => { root.unmount(); });
    }
    globalThis.fetch = originalFetch;
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  function installAuthBridge(initial: AuthState, retryImpl: () => Promise<AuthAccountSyncStateSnapshot>, initialSync?: AuthAccountSyncSettled) {
    const syncRevision = initialSync?.revision ?? 0;
    const latestSync = initialSync ?? null;
    const latestRequestSeq = initialSync?.requestSeq ?? 0;
    const auth = {
      getState: async () => initial,
      onStateChanged: () => () => undefined,
      getAccountSyncState: async () => ({
        revision: syncRevision,
        latest: latestSync,
        latestRequestSeq,
      }),
      onAccountSyncSettled: () => () => undefined,
      retryAccountSync: retryImpl,
    };
    const win = new EventTarget();
    Object.assign(win, { electronAPI: { auth } });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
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

  it('auto-triggers retryAccountSync once on account mismatch and lets Retry re-sync before refreshing', async () => {
    const events: string[] = [];
    let synced = false;
    let failSyncOnce = true;

    installAuthBridge(AUTH_A, async () => {
      events.push('ipc:retryAccountSync');
      if (failSyncOnce) {
        failSyncOnce = false;
        return { revision: 1, latest: null, latestRequestSeq: 1 };
      }
      synced = true;
      return {
        revision: 2,
        latest: { revision: 2, requestSeq: 2, accountKey: ACCOUNT_A, verified: true, ok: true, applied: true, status: 200 },
        latestRequestSeq: 2,
      };
    });

    globalThis.fetch = (async () => {
      events.push('http:list');
      if (!synced) {
        return Response.json([], { headers: { [CRON_ACCOUNT_KEY_HEADER]: 'null' } });
      }
      return Response.json([TASK_A], {
        headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_A) },
      });
    }) as typeof fetch;

    let latest!: ReturnType<typeof useCronTasks>;
    function Harness() {
      const value = useCronTasks();
      useEffect(() => { latest = value; }, [value]);
      return null;
    }
    await act(async () => { roots.push(create(createElement(Harness))); });
    await waitFor(() => !latest.loading && events.filter((e) => e === 'ipc:retryAccountSync').length === 1);
    assert.equal(latest.loadFailure, 'account');
    assert.deepEqual(latest.tasks, []);

    events.length = 0;
    await act(async () => {
      await Promise.all([latest.retry(), latest.retry()]);
    });
    assert.equal(events.filter((e) => e === 'ipc:retryAccountSync').length, 1, 'concurrent retry() calls deduplicate IPC sync');
    assert.equal(events[0], 'ipc:retryAccountSync', 'IPC re-sync must finish before refreshing task list');
    assert.equal(latest.loadFailure, null);
    assert.deepEqual(latest.tasks, [TASK_A]);
  });

  it('skips retryAccountSync on ordinary request 503 when account sync is already verified', async () => {
    let ipcCalls = 0;
    const verifiedSync: AuthAccountSyncSettled = {
      revision: 1,
      requestSeq: 1,
      accountKey: ACCOUNT_A,
      verified: true,
      ok: true,
      applied: true,
      status: 200,
    };
    installAuthBridge(AUTH_A, async () => {
      ipcCalls += 1;
      return { revision: 1, latest: verifiedSync, latestRequestSeq: 1 };
    }, verifiedSync);

    let fail = true;
    globalThis.fetch = (async () => {
      if (fail) return new Response('unavailable', { status: 503 });
      return Response.json([TASK_A], {
        headers: { [CRON_ACCOUNT_KEY_HEADER]: encodeCronAccountHeader(ACCOUNT_A) },
      });
    }) as typeof fetch;

    let latest!: ReturnType<typeof useCronTasks>;
    function Harness() {
      const value = useCronTasks();
      useEffect(() => { latest = value; }, [value]);
      return null;
    }
    await act(async () => { roots.push(create(createElement(Harness))); });
    await waitFor(() => !latest.loading && latest.loadFailure === 'request');

    fail = false;
    await act(async () => { await latest.retry(); });
    assert.equal(ipcCalls, 0);
    assert.equal(latest.loadFailure, null);
    assert.deepEqual(latest.tasks, [TASK_A]);
  });

  it('never invokes retryAccountSync when signed out', async () => {
    let ipcCalls = 0;
    installAuthBridge(AUTH_SIGNED_OUT, async () => {
      ipcCalls += 1;
      return { revision: 0, latest: null, latestRequestSeq: 0 };
    });
    globalThis.fetch = (async () => Response.json([])) as typeof fetch;

    let latest!: ReturnType<typeof useCronTasks>;
    function Harness() {
      const value = useCronTasks();
      useEffect(() => { latest = value; }, [value]);
      return null;
    }
    await act(async () => { roots.push(create(createElement(Harness))); });
    await waitFor(() => !latest.loading);
    await act(async () => { await latest.retry(); });
    assert.equal(ipcCalls, 0);
  });
});
