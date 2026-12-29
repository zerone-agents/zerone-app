import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createElement, useEffect } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { SessionListItem } from '../../components/layout/SessionListItem';
import { useCronHandler } from '../../components/layout/use-cron-handler';
import { AppRouterProvider } from '../../hooks/useAppRouter';
import { TooltipProvider } from '../../components/ui/tooltip';
import type { AppRouter } from '../../lib/workspace-navigation/router-facade';
import {
  acceptSessionInventory,
  acceptSessionSignal,
  acceptSessionSummarySnapshot,
  clearSessionStreamStore,
  getSessionStreamSummaries,
} from '../../lib/session-stream-store';
import { LiveStreamSync } from '../../lib/live-stream/sync-client';
import { StreamControlSession } from '../../lib/live-stream/control-session';
import { emptyStreamSnapshot } from '../../lib/live-stream/delta-reducer';
import type { StreamGenerationStore } from '../../lib/db/stream-generations';
import type { StreamGenerationInventory, StreamSignal } from '../../lib/live-stream/protocol';
import type { ChatSession, SessionStreamSnapshot } from '../../types';

const originalActEnvironment = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');

function makeSession(id: string, title = `Session ${id}`): ChatSession {
  return {
    id,
    title,
    created_at: '2026-09-10 09:00:00',
    updated_at: '2026-09-10 10:00:00',
    model: '',
    model_selection_id: '',
    system_prompt: '',
    working_directory: '',
    sdk_session_id: '',
    project_name: '',
    status: 'active',
    provider_name: '',
    provider_id: '',
    sdk_cwd: '',
    runtime_status: '',
    runtime_updated_at: '',
    runtime_error: '',
    workspace_directory: '',
    is_user_bound: false,
  };
}

const router: AppRouter = {
  back() {}, forward() {}, refresh() {}, prefetch() {},
  push: () => true,
  replace: () => true,
  confirm: () => null,
};

function renderItem(props: Partial<Parameters<typeof SessionListItem>[0]> = {}): string {
  const session = props.session ?? makeSession('s1');
  const item = createElement(SessionListItem, {
    session,
    isActive: false,
    isArchiving: false,
    isSessionStreaming: false,
    needsApproval: false,
    hasPendingQuestion: false,
    hasCompletedResponse: false,
    formatRelativeTime: () => '1m',
    t: (key: string) => key,
    onArchive: () => undefined,
    onTogglePin: () => undefined,
    ...props,
  });
  return renderToStaticMarkup(
    createElement(AppRouterProvider, { router },
      createElement(TooltipProvider, null, item),
    ),
  );
}

function makeSignal(
  sessionId: string,
  opts: {
    eventSeq: number;
    kind: StreamSignal['kind'];
    action: StreamSignal['action'];
    phase?: StreamSignal['summary']['phase'];
    pendingPermission?: boolean;
    pendingQuestions?: number;
  },
): StreamSignal {
  return {
    type: 'stream.signal',
    sessionId,
    generationId: `gen-${sessionId}`,
    eventId: `gen-${sessionId}:${opts.eventSeq}`,
    eventSeq: opts.eventSeq,
    kind: opts.kind,
    action: opts.action,
    emittedAt: 1000 + opts.eventSeq,
    deliveryDeadlineAt: 5000 + opts.eventSeq,
    summary: {
      phase: opts.phase ?? 'active',
      pendingPermission: opts.pendingPermission ?? false,
      pendingQuestions: opts.pendingQuestions ?? 0,
    },
  };
}

afterEach(() => {
  clearSessionStreamStore();
  if (originalActEnvironment) {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
  } else {
    Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  }
});

test('SessionListItem hides right-side alarm when neither approval nor question is pending', () => {
  const html = renderItem({ needsApproval: false, hasPendingQuestion: false });
  assert.doesNotMatch(html, /role="status"/);
});

test('SessionListItem shows right-side alarm for AskUserQuestion and keeps left indicators intact', () => {
  const streamingHtml = renderItem({
    isSessionStreaming: true,
    hasPendingQuestion: true,
  });
  assert.match(streamingHtml, /role="status"[^>]*aria-label="sessions\.pendingQuestion"/);
  assert.match(streamingHtml, /title="sessions\.pendingQuestion"/);
  // Left orange breathing indicator remains untouched while streaming
  assert.match(streamingHtml, /animate-ping rounded-full bg-status-warning/);

  const completedHtml = renderItem({
    isSessionStreaming: false,
    needsApproval: false,
    hasPendingQuestion: true,
    hasCompletedResponse: true,
  });
  assert.match(completedHtml, /role="status"[^>]*aria-label="sessions\.pendingQuestion"/);
  // Left green dot remains untouched when only a question is pending
  assert.match(completedHtml, /rounded-full bg-status-success/);
});

test('SessionListItem shows right-side alarm for ToolNeedApprove and keeps left streaming dot intact', () => {
  const html = renderItem({
    isSessionStreaming: true,
    needsApproval: true,
  });
  assert.match(html, /role="status"[^>]*aria-label="sessions\.pendingApproval"/);
  assert.match(html, /title="sessions\.pendingApproval"/);
  assert.match(html, /animate-ping rounded-full bg-status-warning/);
});

test('SessionListItem combines label when both approval and question are pending', () => {
  const html = renderItem({
    isSessionStreaming: true,
    needsApproval: true,
    hasPendingQuestion: true,
  });
  assert.match(html, /role="status"[^>]*aria-label="sessions\.pendingApprovalAndQuestion"/);
  assert.match(html, /title="sessions\.pendingApprovalAndQuestion"/);
});

test('SessionListItem alarm stays positioned in right side area and fades on hover/focus-within', () => {
  const html = renderItem({
    needsApproval: true,
  });
  assert.match(html, /group-hover:opacity-0 group-focus-within:opacity-0/);
});

test('SessionListItem right-side alarm ignores stale needsApproval when hasPendingApproval is explicitly false', () => {
  const html = renderItem({
    isSessionStreaming: false,
    needsApproval: true, // stale PanelContext pendingApprovalSessionId
    hasPendingApproval: false,
    hasPendingQuestion: false,
  });
  // Right-side alarm MUST NOT render
  assert.doesNotMatch(html, /role="status"/);
  // Left-side bell indicator logic remains completely untouched
  assert.match(html, /bg-status-warning-muted/);
});

test('summary-only control sync reports background A pending state, C new approval, and clears on reconnect without subscribing data channel', () => {
  const inventories = new Map<string, StreamGenerationInventory>();
  const inventoryListeners = new Map<string, Set<(inventory: StreamGenerationInventory) => void>>();
  const signalListeners = new Map<string, Set<(signal: StreamSignal) => void>>();
  const snapshots = new Map<string, SessionStreamSnapshot>();
  const retainedSignals = new Map<string, StreamSignal[]>();

  const makeInv = (sessionId: string, revision: number, genId: string | null): StreamGenerationInventory => ({
    type: 'stream.generation-inventory',
    sessionId,
    inventoryRevision: revision,
    unreconciledGenerations: [],
    activeGeneration: genId ? {
      generationId: genId,
      state: 'running',
      startedAt: 1000,
      headSeq: null,
      persistedProof: null,
    } : null,
  });

  const makeSnap = (sessionId: string, pendingPermission: boolean, pendingQuestions: number): SessionStreamSnapshot => ({
    ...emptyStreamSnapshot(sessionId, 1000),
    phase: 'active',
    pendingPermission: pendingPermission ? {
      permissionRequestId: `perm-${sessionId}`,
      toolUseId: `tool-${sessionId}`,
      toolName: 'Bash',
      toolInput: {},
    } : null,
    permissionResolved: null,
    pendingQuestions: Array.from({ length: pendingQuestions }, (_, i) => ({
      questionId: `q-${sessionId}-${i}`,
      question: 'Choose an option',
    })),
  });

  const fakeStore = {
    subscribeInventory(sessionId: string, listener: (inventory: StreamGenerationInventory) => void) {
      let set = inventoryListeners.get(sessionId);
      if (!set) inventoryListeners.set(sessionId, set = new Set());
      set.add(listener);
      return () => set!.delete(listener);
    },
    listGenerationInventory(sessionId: string) {
      return inventories.get(sessionId) ?? makeInv(sessionId, 0, null);
    },
    reconcileGeneration() {
      throw new Error('not used');
    },
  } as unknown as StreamGenerationStore;

  const sentData: object[] = [];
  const sentControl: object[] = [];
  const serverRef: { current?: StreamControlSession } = {};

  const sync = new LiveStreamSync({
    sendControl(message) {
      sentControl.push(message);
      serverRef.current?.handle(message as Record<string, unknown>);
    },
    sendData(message) {
      sentData.push(message);
    },
    onInventory: acceptSessionInventory,
    onSummary: acceptSessionSignal,
    onSummarySnapshot: acceptSessionSummarySnapshot,
    onNotification() {},
    onView() {},
    reconcile: async (proof) => proof,
  });

  const serverControl = new StreamControlSession(
    fakeStore,
    (message) => { sync.acceptControl(message); },
    {
      subscribeSignals(sessionId, listener) {
        let set = signalListeners.get(sessionId);
        if (!set) signalListeners.set(sessionId, set = new Set());
        set.add(listener);
        return () => set!.delete(listener);
      },
      getSignals(sessionId, generationId) {
        return retainedSignals.get(`${sessionId}:${generationId}`) ?? [];
      },
      getSnapshot(sessionId) {
        return snapshots.get(sessionId) ?? null;
      },
    },
  );
  serverRef.current = serverControl;

  // Initial server state:
  // - A already has both pending approval and pending question
  // - B is foreground idle (cold open B)
  // - C is idle in the session list
  // - D has a pending approval that will reconcile while disconnected
  inventories.set('session-a', makeInv('session-a', 1, 'gen-a'));
  snapshots.set('session-a', makeSnap('session-a', true, 1));
  retainedSignals.set('session-a:gen-a', [
    { ...makeSignal('session-a', { eventSeq: 1, kind: 'permission', action: 'requested', pendingPermission: true, pendingQuestions: 1 }), generationId: 'gen-a' },
    { ...makeSignal('session-a', { eventSeq: 2, kind: 'question', action: 'requested', pendingPermission: true, pendingQuestions: 1 }), generationId: 'gen-a' },
  ]);
  inventories.set('session-b', makeInv('session-b', 1, null));
  inventories.set('session-c', makeInv('session-c', 1, null));
  inventories.set('session-d', makeInv('session-d', 1, 'gen-d'));
  snapshots.set('session-d', makeSnap('session-d', true, 0));
  retainedSignals.set('session-d:gen-d', [
    { ...makeSignal('session-d', { eventSeq: 1, kind: 'permission', action: 'requested', pendingPermission: true }), generationId: 'gen-d' },
  ]);

  // Cold-open B; list observes A, B, C, D on control channel only
  sync.setSessions(['session-b']);
  sync.setSummarySessions(['session-a', 'session-b', 'session-c', 'session-d']);
  sync.controlOpened();
  sync.dataOpened();

  // Zero data/content channel subscriptions for background sessions A, C, D
  assert.equal(sentData.length, 0);

  // A and D alarms are immediately visible on cold open of B
  assert.equal(getSessionStreamSummaries().get('session-a')?.needsApproval, true);
  assert.equal(getSessionStreamSummaries().get('session-a')?.hasPendingQuestion, true);
  assert.equal(getSessionStreamSummaries().get('session-d')?.needsApproval, true);
  assert.equal(getSessionStreamSummaries().get('session-c')?.needsApproval ?? false, false);

  // C later starts a new running generation and triggers approval
  const invC = makeInv('session-c', 2, 'gen-c');
  inventories.set('session-c', invC);
  snapshots.set('session-c', makeSnap('session-c', true, 0));
  for (const listener of inventoryListeners.get('session-c') ?? []) listener(invC);
  const sigC: StreamSignal = {
    ...makeSignal('session-c', { eventSeq: 1, kind: 'permission', action: 'requested', pendingPermission: true }),
    generationId: 'gen-c',
  };
  retainedSignals.set('session-c:gen-c', [sigC]);
  for (const listener of signalListeners.get('session-c') ?? []) listener(sigC);

  assert.equal(getSessionStreamSummaries().get('session-c')?.needsApproval, true);
  assert.equal(sentData.length, 0);

  // Simulate control WS disconnect:
  // - A resolves ONLY question (approval remains pending, same gen-a)
  // - C resolves its ONLY approval (0 retained signals left, same gen-c)
  // - D finishes and reconciles (activeGeneration: null)
  sync.controlClosed();

  snapshots.set('session-a', makeSnap('session-a', true, 0));
  retainedSignals.set('session-a:gen-a', [
    { ...makeSignal('session-a', { eventSeq: 1, kind: 'permission', action: 'requested', pendingPermission: true, pendingQuestions: 0 }), generationId: 'gen-a' },
  ]);
  snapshots.set('session-c', makeSnap('session-c', false, 0));
  retainedSignals.set('session-c:gen-c', []);
  inventories.set('session-d', makeInv('session-d', 2, null));
  snapshots.delete('session-d');
  retainedSignals.delete('session-d:gen-d');

  // Reconnect control WS
  sync.controlOpened();

  // A keeps approval, clears question (same generationId)
  assert.equal(getSessionStreamSummaries().get('session-a')?.needsApproval, true);
  assert.equal(getSessionStreamSummaries().get('session-a')?.hasPendingQuestion, false);
  // C clears approval even with 0 remaining signals (same generationId)
  assert.equal(getSessionStreamSummaries().get('session-c')?.needsApproval, false);
  assert.equal(getSessionStreamSummaries().get('session-c')?.hasPendingQuestion, false);
  // D clears stale approval after reconciling while disconnected
  assert.equal(getSessionStreamSummaries().get('session-d')?.needsApproval, false);
  assert.equal(getSessionStreamSummaries().get('session-d')?.active, false);

  sync.dispose();
  serverControl.dispose();
  assert.ok(sentControl.length > 0);
});

test('useCronHandler tracks background approval and question states independently across multiple sessions', async () => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });

  let latest!: ReturnType<typeof useCronHandler>;
  function Harness() {
    const value = useCronHandler('active-session');
    useEffect(() => {
      latest = value;
    }, [value]);
    return null;
  }

  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(createElement(Harness));
  });

  try {
    // Session A triggers AskUserQuestion
    await act(async () => {
      acceptSessionSignal(makeSignal('session-a', {
        eventSeq: 1,
        kind: 'question',
        action: 'requested',
        pendingQuestions: 1,
      }));
    });
    assert.equal(latest.pendingQuestionSessionIds.has('session-a'), true);
    assert.equal(latest.pendingApprovalSessionIds.has('session-a'), false);
    assert.equal(latest.pendingQuestionSessionIds.has('session-b'), false);

    // Session B triggers ToolNeedApprove concurrently
    await act(async () => {
      acceptSessionSignal(makeSignal('session-b', {
        eventSeq: 1,
        kind: 'permission',
        action: 'requested',
        pendingPermission: true,
      }));
    });
    assert.equal(latest.pendingQuestionSessionIds.has('session-a'), true);
    assert.equal(latest.pendingApprovalSessionIds.has('session-a'), false);
    assert.equal(latest.pendingApprovalSessionIds.has('session-b'), true);
    assert.equal(latest.pendingQuestionSessionIds.has('session-b'), false);

    // Session A also triggers ToolNeedApprove (both pending at once)
    await act(async () => {
      acceptSessionSignal(makeSignal('session-a', {
        eventSeq: 2,
        kind: 'permission',
        action: 'requested',
        pendingPermission: true,
        pendingQuestions: 1,
      }));
    });
    assert.equal(latest.pendingApprovalSessionIds.has('session-a'), true);
    assert.equal(latest.pendingQuestionSessionIds.has('session-a'), true);

    // Session A resolves ToolNeedApprove only -> AskUserQuestion MUST remain active
    await act(async () => {
      acceptSessionSignal(makeSignal('session-a', {
        eventSeq: 3,
        kind: 'permission',
        action: 'resolved',
        pendingPermission: false,
        pendingQuestions: 1,
      }));
    });
    assert.equal(latest.pendingApprovalSessionIds.has('session-a'), false);
    assert.equal(latest.pendingQuestionSessionIds.has('session-a'), true);
    // Session B is completely unaffected
    assert.equal(latest.pendingApprovalSessionIds.has('session-b'), true);

    // Session A resolves AskUserQuestion -> both cleared for A, B unaffected
    await act(async () => {
      acceptSessionSignal(makeSignal('session-a', {
        eventSeq: 4,
        kind: 'question',
        action: 'resolved',
        pendingPermission: false,
        pendingQuestions: 0,
      }));
    });
    assert.equal(latest.pendingApprovalSessionIds.has('session-a'), false);
    assert.equal(latest.pendingQuestionSessionIds.has('session-a'), false);
    assert.equal(latest.pendingApprovalSessionIds.has('session-b'), true);

    // Session B interrupted / terminal clears its pending approval
    await act(async () => {
      acceptSessionInventory({
        type: 'stream.generation-inventory',
        sessionId: 'session-b',
        inventoryRevision: 1,
        unreconciledGenerations: [],
        activeGeneration: {
          generationId: 'gen-session-b',
          state: 'interrupted',
          startedAt: 1000,
          headSeq: 2,
          persistedProof: null,
          interruptedAt: 2000,
        },
      });
    });
    assert.equal(latest.pendingApprovalSessionIds.has('session-b'), false);
    assert.equal(latest.pendingQuestionSessionIds.has('session-b'), false);
  } finally {
    await act(async () => {
      root.unmount();
    });
  }
});
