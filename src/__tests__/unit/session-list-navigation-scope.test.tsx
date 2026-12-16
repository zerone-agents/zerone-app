import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { SessionListSection } from '../../components/layout/SessionListSection';
import { ProjectGroupHeader } from '../../components/layout/ProjectGroupHeader';
import { SessionListItem } from '../../components/layout/SessionListItem';
import { AppRouterContext } from '../../hooks/useAppRouter';
import { PanelContext, StreamingContext, type PanelContextValue } from '../../hooks/usePanel';
import { LastConversationConfigProvider } from '../../hooks/useLastConversationConfig';
import { TooltipProvider } from '../../components/ui/tooltip';
import type { AppRouter } from '../../lib/workspace-navigation/router-facade';
import type { NavigationApproval } from '../../lib/workspace-navigation/approval';
import type { ChatSession, LastConversationConfig } from '../../types';

const originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalFetch = globalThis.fetch;
const roots: ReactTestRenderer[] = [];
const noop = () => {};

const lastConfig: LastConversationConfig = {
  agentId: 'general',
  providerId: 'provider',
  modelSelectionId: 'model',
  model: 'model',
  effort: '',
  permissionProfile: 'default',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function session(id: string, title: string): ChatSession {
  return {
    id,
    title,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    model: 'model',
    model_selection_id: 'model',
    system_prompt: '',
    working_directory: '/repo',
    sdk_session_id: `sdk-${id}`,
    project_name: 'repo',
    status: 'active',
    provider_name: 'provider',
    provider_id: 'provider',
    sdk_cwd: '/repo',
    runtime_status: 'idle',
    runtime_updated_at: '',
    runtime_error: '',
    workspace_directory: `/workspaces/${id}`,
    is_user_bound: true,
  };
}

const sessions = [session('session-a', 'A'), session('session-b', 'B')];

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  const documentTarget = Object.assign(new EventTarget(), {
    documentElement: { scrollLeft: 0, scrollTop: 0 },
    body: { scrollLeft: 0, scrollTop: 0 },
    head: { appendChild: noop },
    createElement: () => ({ animate: noop, style: {} }),
  });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: documentTarget });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      location: { href: 'http://localhost/chat/session-a', origin: 'http://localhost' },
      document: documentTarget,
      innerWidth: 1024,
      innerHeight: 768,
      pageYOffset: 0,
      scrollTo: noop,
      setTimeout,
      clearTimeout,
      getComputedStyle: () => ({ position: 'static', getPropertyValue: () => '' }),
      matchMedia: () => ({ matches: true, addEventListener: noop, removeEventListener: noop }),
    }),
  });
});

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount(); });
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
  if (originalActEnvironment) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
  else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function baseRouter(overrides: Partial<AppRouter>): AppRouter {
  return {
    back: noop,
    forward: noop,
    refresh: noop,
    push: () => true,
    replace: () => true,
    prefetch: noop,
    confirm: () => null,
    ...overrides,
  };
}

function listElement(router: AppRouter, pathname: string) {
  const panel = {
    streamingSessionId: '',
    pendingApprovalSessionId: '',
  } as unknown as PanelContextValue;
  const streaming = {
    activeStreamingSessions: new Set<string>(),
    pendingApprovalSessionIds: new Set<string>(),
    completedSessions: new Set<string>(),
    markSessionRead: noop,
  };
  return createElement(PathnameContext.Provider, { value: pathname },
    createElement(AppRouterContext.Provider, { value: router },
      createElement(PanelContext.Provider, { value: panel },
        createElement(StreamingContext.Provider, { value: streaming },
          createElement(LastConversationConfigProvider, null,
            createElement(TooltipProvider, null,
              createElement(SessionListSection)))))));
}

async function renderList(router: AppRouter, pathname = '/chat/session-a'): Promise<ReactTestRenderer> {
  let root!: ReactTestRenderer;
  await act(async () => { root = create(listElement(router, pathname)); });
  roots.push(root);
  return root;
}

function installFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  globalThis.fetch = async (input, init) => handler(String(input), init);
}

function installBaseFetch(pending?: { url: string; method: string; init?: RequestInit; response: ReturnType<typeof deferred<Response>> }) {
  installFetch((url, init) => {
    if (pending && url === pending.url && init?.method === pending.method) {
      pending.init = init;
      return pending.response.promise;
    }
    if (url === '/api/settings/app') return Response.json({ settings: {} });
    if (url === '/api/chat/sessions' && (!init?.method || init.method === 'GET')) {
      return Response.json({ sessions });
    }
    if (url === '/api/chat/last-config') return Response.json({ config: lastConfig });
    return Response.json({});
  });
}

function clickEvent() {
  return { preventDefault: noop, stopPropagation: noop } as unknown as React.MouseEvent;
}

test('project session creation cannot navigate after the source route changes', async () => {
  const pending = { url: '/api/chat/sessions', method: 'POST', init: undefined as RequestInit | undefined, response: deferred<Response>() };
  installBaseFetch(pending);
  let pushCalls = 0;
  const approval = { consumed: false } as NavigationApproval;
  const router = baseRouter({
    confirm: () => approval,
    push: () => { pushCalls += 1; return true; },
  });
  const root = await renderList(router);
  let createPromise!: Promise<void>;
  await act(async () => {
    createPromise = root.root.findByType(ProjectGroupHeader).props.onCreateSession(clickEvent());
  });
  assert.ok(pending.init, 'POST started before the route change');
  assert.equal(pending.init.signal?.aborted, false);

  await act(async () => { root.update(listElement(router, '/chat/session-b')); });
  assert.equal(pending.init.signal?.aborted, true, 'changing source route aborts the pending POST');

  await act(async () => {
    pending.response.resolve(Response.json({ session: { id: 'created' } }));
    await createPromise;
  });
  assert.equal(pushCalls, 0);
});

test('project session creation cannot navigate after the list unmounts', async () => {
  const pending = { url: '/api/chat/sessions', method: 'POST', init: undefined as RequestInit | undefined, response: deferred<Response>() };
  installBaseFetch(pending);
  let pushCalls = 0;
  const approval = { consumed: false } as NavigationApproval;
  const router = baseRouter({
    confirm: () => approval,
    push: () => { pushCalls += 1; return true; },
  });
  const root = await renderList(router);
  let createPromise!: Promise<void>;
  await act(async () => {
    createPromise = root.root.findByType(ProjectGroupHeader).props.onCreateSession(clickEvent());
  });
  assert.ok(pending.init);

  roots.splice(roots.indexOf(root), 1);
  await act(async () => { root.unmount(); });
  assert.equal(pending.init.signal?.aborted, true, 'unmount aborts the pending POST');

  await act(async () => {
    pending.response.resolve(Response.json({ session: { id: 'created' } }));
    await createPromise;
  });
  assert.equal(pushCalls, 0);
});

test('current session archive cannot navigate after the source route changes', async () => {
  const pending = { url: '/api/chat/sessions/session-a', method: 'PATCH', init: undefined as RequestInit | undefined, response: deferred<Response>() };
  installBaseFetch(pending);
  let pushCalls = 0;
  const approval = { consumed: false } as NavigationApproval;
  const router = baseRouter({
    confirm: () => approval,
    push: () => { pushCalls += 1; return true; },
  });
  const root = await renderList(router);
  const item = root.root.findAllByType(SessionListItem).find(node => node.props.session.id === 'session-a');
  assert.ok(item);
  let archivePromise!: Promise<void>;
  await act(async () => {
    archivePromise = item.props.onArchive(clickEvent(), 'session-a');
  });
  assert.ok(pending.init);
  assert.equal(pending.init.signal?.aborted, false);

  await act(async () => { root.update(listElement(router, '/chat/session-b')); });
  assert.equal(pending.init.signal?.aborted, true, 'changing source route aborts the pending PATCH');

  await act(async () => {
    pending.response.resolve(Response.json({}));
    await archivePromise;
  });
  assert.equal(pushCalls, 0);
});

test('current session archive cannot navigate after the list unmounts', async () => {
  const pending = { url: '/api/chat/sessions/session-a', method: 'PATCH', init: undefined as RequestInit | undefined, response: deferred<Response>() };
  installBaseFetch(pending);
  let pushCalls = 0;
  const approval = { consumed: false } as NavigationApproval;
  const router = baseRouter({
    confirm: () => approval,
    push: () => { pushCalls += 1; return true; },
  });
  const root = await renderList(router);
  const item = root.root.findAllByType(SessionListItem).find(node => node.props.session.id === 'session-a');
  assert.ok(item);
  let archivePromise!: Promise<void>;
  await act(async () => {
    archivePromise = item.props.onArchive(clickEvent(), 'session-a');
  });
  assert.ok(pending.init);

  roots.splice(roots.indexOf(root), 1);
  await act(async () => { root.unmount(); });
  assert.equal(pending.init.signal?.aborted, true, 'unmount aborts the pending PATCH');

  await act(async () => {
    pending.response.resolve(Response.json({}));
    await archivePromise;
  });
  assert.equal(pushCalls, 0);
});
