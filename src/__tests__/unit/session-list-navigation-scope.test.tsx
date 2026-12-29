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
import { clearQueue, enqueueMessage, getQueue } from '../../lib/message-queue';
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
  clearQueue('session-a');
  clearQueue('session-b');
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
    pendingQuestionSessionIds: new Set<string>(),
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

interface PendingRequest {
  url: string;
  method: string;
  init?: RequestInit;
  response: ReturnType<typeof deferred<Response>>;
}

function installBaseFetch(pending?: PendingRequest | PendingRequest[]) {
  const pendingRequests = pending ? (Array.isArray(pending) ? pending : [pending]) : [];
  installFetch((url, init) => {
    const match = pendingRequests.find(request => request.url === url && request.method === init?.method);
    if (match) {
      match.init = init;
      return match.response.promise;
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

test('project session creation cannot notify after the live URL changes before React commits', async () => {
  const pending: PendingRequest = { url: '/api/chat/sessions', method: 'POST', response: deferred<Response>() };
  installBaseFetch(pending);
  let pushCalls = 0;
  let createdEvents = 0;
  window.addEventListener('session-created', () => { createdEvents += 1; });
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

  window.location.href = 'http://localhost/chat/session-b';
  await act(async () => {
    pending.response.resolve(Response.json({ session: { id: 'created' } }));
    await createPromise;
  });

  assert.equal(createdEvents, 0);
  assert.equal(pushCalls, 0);
});

test('current session archive cannot update the list, notify, clear the queue, or navigate after the live URL changes', async () => {
  const pending: PendingRequest = { url: '/api/chat/sessions/session-a', method: 'PATCH', response: deferred<Response>() };
  installBaseFetch(pending);
  enqueueMessage('session-a', { content: 'queued' });
  let pushCalls = 0;
  let archivedEvents = 0;
  window.addEventListener('session-archived', () => { archivedEvents += 1; });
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

  window.location.href = 'http://localhost/chat/session-b';
  await act(async () => {
    pending.response.resolve(Response.json({}));
    await archivePromise;
  });

  assert.equal(archivedEvents, 0);
  assert.equal(getQueue('session-a').length, 1);
  assert.ok(root.root.findAllByType(SessionListItem).some(node => node.props.session.id === 'session-a'));
  assert.equal(pushCalls, 0);
});

test('stale archive completion cannot clear a newer archive loading state', async () => {
  const pendingA: PendingRequest = { url: '/api/chat/sessions/session-a', method: 'PATCH', response: deferred<Response>() };
  const pendingB: PendingRequest = { url: '/api/chat/sessions/session-b', method: 'PATCH', response: deferred<Response>() };
  installBaseFetch([pendingA, pendingB]);
  const approval = { consumed: false } as NavigationApproval;
  const router = baseRouter({ confirm: () => approval, push: () => true });
  const root = await renderList(router);
  const itemA = root.root.findAllByType(SessionListItem).find(node => node.props.session.id === 'session-a');
  assert.ok(itemA);
  let archiveA!: Promise<void>;
  await act(async () => { archiveA = itemA.props.onArchive(clickEvent(), 'session-a'); });
  assert.ok(pendingA.init);

  await act(async () => { root.update(listElement(router, '/chat/session-b')); });
  assert.equal(pendingA.init.signal?.aborted, true);
  const itemB = root.root.findAllByType(SessionListItem).find(node => node.props.session.id === 'session-b');
  assert.ok(itemB);
  let archiveB!: Promise<void>;
  await act(async () => { archiveB = itemB.props.onArchive(clickEvent(), 'session-b'); });
  assert.ok(pendingB.init);

  await act(async () => {
    pendingA.response.resolve(Response.json({}));
    await archiveA;
  });
  const loadingB = root.root.findAllByType(SessionListItem).find(node => node.props.session.id === 'session-b');
  assert.ok(loadingB);
  assert.equal(loadingB.props.isArchiving, true, 'the stale request must not clear the newer request loading state');

  await act(async () => {
    pendingB.response.resolve(Response.json({}));
    await archiveB;
  });
  const archivedB = root.root.findAllByType(SessionListItem).find(node => node.props.session.id === 'session-b');
  assert.equal(archivedB, undefined, 'the current request removes the archived session');
});

test('archive actions are serialized and preserve list updates made while a request is pending', async () => {
  const pendingA: PendingRequest = { url: '/api/chat/sessions/session-a', method: 'PATCH', response: deferred<Response>() };
  const pendingB: PendingRequest = { url: '/api/chat/sessions/session-b', method: 'PATCH', response: deferred<Response>() };
  installBaseFetch([pendingA, pendingB]);
  const approval = { consumed: false } as NavigationApproval;
  const router = baseRouter({ confirm: () => approval, push: () => true });
  const root = await renderList(router, '/chat/session-a');
  const itemA = root.root.findAllByType(SessionListItem).find(node => node.props.session.id === 'session-a');
  const itemB = root.root.findAllByType(SessionListItem).find(node => node.props.session.id === 'session-b');
  assert.ok(itemA);
  assert.ok(itemB);

  let archiveA!: Promise<void>;
  await act(async () => { archiveA = itemA.props.onArchive(clickEvent(), 'session-a'); });
  await act(async () => { void itemB.props.onArchive(clickEvent(), 'session-b'); });
  assert.ok(pendingA.init);
  assert.equal(pendingB.init, undefined, 'a second archive cannot start while the first is active');

  const pendingItems = root.root.findAllByType(SessionListItem);
  assert.equal(pendingItems.find(node => node.props.session.id === 'session-a')?.props.isArchiving, true);
  assert.equal(pendingItems.find(node => node.props.session.id === 'session-b')?.props.isArchiving, true);

  await act(async () => {
    window.dispatchEvent(new CustomEvent('session-updated', { detail: { id: 'session-b', title: 'B updated' } }));
  });
  await act(async () => {
    pendingA.response.resolve(Response.json({}));
    await archiveA;
  });
  const afterA = root.root.findAllByType(SessionListItem);
  assert.equal(afterA.some(node => node.props.session.id === 'session-a'), false);
  assert.equal(afterA.find(node => node.props.session.id === 'session-b')?.props.session.title, 'B updated');
  assert.equal(afterA.find(node => node.props.session.id === 'session-b')?.props.isArchiving, false);

  let archiveB!: Promise<void>;
  await act(async () => { archiveB = afterA.find(node => node.props.session.id === 'session-b')!.props.onArchive(clickEvent(), 'session-b'); });
  assert.ok(pendingB.init);
  await act(async () => {
    pendingB.response.resolve(Response.json({}));
    await archiveB;
  });
  assert.equal(root.root.findAllByType(SessionListItem).length, 0, 'sequential archives stay removed');
});

test('non-current session archive is scoped and cannot update state after the source route changes', async () => {
  const pending: PendingRequest = { url: '/api/chat/sessions/session-b', method: 'PATCH', response: deferred<Response>() };
  installBaseFetch(pending);
  enqueueMessage('session-b', { content: 'queued' });
  let archivedEvents = 0;
  window.addEventListener('session-archived', () => { archivedEvents += 1; });
  const router = baseRouter({ confirm: () => null, push: () => true });
  const root = await renderList(router, '/chat/session-a');
  const item = root.root.findAllByType(SessionListItem).find(node => node.props.session.id === 'session-b');
  assert.ok(item);
  let archivePromise!: Promise<void>;
  await act(async () => { archivePromise = item.props.onArchive(clickEvent(), 'session-b'); });
  assert.ok(pending.init?.signal, 'non-current archive must still have a scoped request signal');

  await act(async () => { root.update(listElement(router, '/chat/session-b')); });
  assert.equal(pending.init.signal?.aborted, true);
  await act(async () => {
    pending.response.resolve(Response.json({}));
    await archivePromise;
  });

  assert.equal(archivedEvents, 0);
  assert.equal(getQueue('session-b').length, 1);
  assert.ok(root.root.findAllByType(SessionListItem).some(node => node.props.session.id === 'session-b'));
});
