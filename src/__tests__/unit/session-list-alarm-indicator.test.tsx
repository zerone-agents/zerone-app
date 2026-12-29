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
  acceptSessionSummarySync,
  clearSessionStreamStore,
  getSessionGenerationId,
  getSessionSnapshot,
  getSessionStreamSummaries,
  notifySessionReconciled,
  setSessionLiveView,
  setSessionSnapshot,
} from '../../lib/session-stream-store';
import { LiveStreamSync } from '../../lib/live-stream/sync-client';
import { StreamControlSession } from '../../lib/live-stream/control-session';
import { emptyStreamSnapshot } from '../../lib/live-stream/delta-reducer';
import type { StreamGenerationStore } from '../../lib/db/stream-generations';
import type { StreamGenerationInventory, StreamSignal, StreamSummarySnapshot } from '../../lib/live-stream/protocol';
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

test('summary-only control sync reports background A pending state, C new approval, 1025+ sessions, and clears on reconnect without subscribing data channel or fetching history', () => {
  const inventories = new Map<string, StreamGenerationInventory>();
  const inventoryListeners = new Map<string, Set<(inventory: StreamGenerationInventory) => void>>();
  const signalListeners = new Map<string, Set<(signal: StreamSignal) => void>>();
  const globalSignalListeners = new Set<(signal: StreamSignal) => void>();
  const snapshots = new Map<string, { generationId: string; snapshot: SessionStreamSnapshot }>();
  const originalFetch = globalThis.fetch;
  let historyGetCount = 0;
  globalThis.fetch = async () => {
    historyGetCount += 1;
    return new Response('unavailable', { status: 503 });
  };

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

  const toSummarySnapshot = (sessionId: string): StreamSummarySnapshot | null => {
    const entry = snapshots.get(sessionId);
    if (!entry) return null;
    const phase = entry.snapshot.phase === 'reconnecting' ? 'active' : entry.snapshot.phase;
    return {
      type: 'stream.summary-snapshot',
      sessionId,
      generationId: entry.generationId,
      summary: {
        phase,
        pendingPermission: phase === 'active' && !!entry.snapshot.pendingPermission && !entry.snapshot.permissionResolved,
        pendingQuestions: phase === 'active' ? entry.snapshot.pendingQuestions.length : 0,
      },
    };
  };

  const emitSignal = (signal: StreamSignal) => {
    for (const listener of signalListeners.get(signal.sessionId) ?? []) listener(signal);
    for (const listener of globalSignalListeners) listener(signal);
  };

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
    onSummarySync: acceptSessionSummarySync,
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
      subscribeAllSignals(listener) {
        globalSignalListeners.add(listener);
        return () => globalSignalListeners.delete(listener);
      },
      getAllSummarySnapshots() {
        return [...snapshots.keys()].map(toSummarySnapshot).filter((item): item is StreamSummarySnapshot => item !== null);
      },
      getSignals() { return []; },
      getSnapshot(sessionId) { return snapshots.get(sessionId)?.snapshot ?? null; },
    },
  );
  serverRef.current = serverControl;

  try {
    // Initial server state:
    // - A already has both pending approval and pending question
    // - B is foreground idle (cold open B)
    // - C is idle
    // - D has pending approval that will finish & disappear while disconnected
    // - s-1024 and s-1025 verify zero truncation beyond 1024 sessions
    inventories.set('session-a', makeInv('session-a', 1, 'gen-a'));
    snapshots.set('session-a', { generationId: 'gen-a', snapshot: makeSnap('session-a', true, 1) });
    inventories.set('session-b', makeInv('session-b', 1, null));
    inventories.set('session-c', makeInv('session-c', 1, null));
    inventories.set('session-d', makeInv('session-d', 1, 'gen-d'));
    snapshots.set('session-d', { generationId: 'gen-d', snapshot: makeSnap('session-d', true, 0) });

    // Cold-open B; list enables unbounded summary subscription (no data channel for A, C, D)
    sync.setSessions(['session-b']);
    sync.setSummarySubscribed(true);
    sync.controlOpened();
    sync.dataOpened();

    // Zero data/content channel subscriptions and zero history GETs
    assert.equal(sentData.length, 0);
    assert.equal(historyGetCount, 0);

    // A and D alarms are immediately visible on cold open of B
    assert.equal(getSessionStreamSummaries().get('session-a')?.needsApproval, true);
    assert.equal(getSessionStreamSummaries().get('session-a')?.hasPendingQuestion, true);
    assert.equal(getSessionStreamSummaries().get('session-d')?.needsApproval, true);
    assert.equal(getSessionStreamSummaries().get('session-c')?.needsApproval ?? false, false);

    // C, s-1024, and s-1025 later trigger approvals (beyond any 1024 list cap)
    for (const sid of ['session-c', 's-1024', 's-1025']) {
      const genId = `gen-${sid}`;
      snapshots.set(sid, { generationId: genId, snapshot: makeSnap(sid, true, 0) });
      emitSignal({
        ...makeSignal(sid, { eventSeq: 1, kind: 'permission', action: 'requested', pendingPermission: true }),
        generationId: genId,
      });
    }
    assert.equal(getSessionStreamSummaries().get('session-c')?.needsApproval, true);
    assert.equal(getSessionStreamSummaries().get('s-1024')?.needsApproval, true);
    assert.equal(getSessionStreamSummaries().get('s-1025')?.needsApproval, true);
    assert.equal(sentData.length, 0);

    // Simulate an interrupted summary-only session with recoveredInputId: must NOT trigger history GET
    snapshots.set('session-interrupted', {
      generationId: 'gen-int',
      snapshot: { ...emptyStreamSnapshot('session-interrupted', 1000), phase: 'error' },
    });
    emitSignal({
      ...makeSignal('session-interrupted', {
        eventSeq: 1,
        kind: 'failed',
        action: 'terminal',
        phase: 'error',
        pendingPermission: false,
        pendingQuestions: 0,
      }),
      generationId: 'gen-int',
      reason: 'server-restart',
    });
    assert.equal(historyGetCount, 0);

    // Simulate control WS disconnect:
    // - A resolves ONLY question (approval remains pending, same gen-a)
    // - C and s-1025 resolve their ONLY approval (same generationId)
    // - s-1024 keeps approval pending
    // - D finishes and is evicted from registry
    sync.controlClosed();

    snapshots.set('session-a', { generationId: 'gen-a', snapshot: makeSnap('session-a', true, 0) });
    snapshots.set('session-c', { generationId: 'gen-c', snapshot: makeSnap('session-c', false, 0) });
    snapshots.set('s-1025', { generationId: 'gen-s-1025', snapshot: makeSnap('s-1025', false, 0) });
    snapshots.delete('session-d');

    // Reconnect control WS -> authoritative summary-sync reconciles all sessions
    sync.controlOpened();

    assert.equal(getSessionStreamSummaries().get('session-a')?.needsApproval, true);
    assert.equal(getSessionStreamSummaries().get('session-a')?.hasPendingQuestion, false);
    assert.equal(getSessionStreamSummaries().get('session-c')?.needsApproval, false);
    assert.equal(getSessionStreamSummaries().get('session-c')?.hasPendingQuestion, false);
    assert.equal(getSessionStreamSummaries().get('s-1024')?.needsApproval, true);
    assert.equal(getSessionStreamSummaries().get('s-1025')?.needsApproval, false);
    assert.equal(getSessionStreamSummaries().get('session-d')?.needsApproval, false);
    assert.equal(getSessionStreamSummaries().get('session-d')?.active, false);
    assert.equal(historyGetCount, 0);
    assert.ok(sentControl.length > 0);
  } finally {
    globalThis.fetch = originalFetch;
    sync.dispose();
    serverControl.dispose();
  }
});

test('acceptSessionInventory keeps generation id for reconciled ACK cleanup (#330) and protects startup window (#331)', () => {
  // #330: B foreground pending approval -> inventory activeGeneration: null arrives BEFORE ACK -> ACK clears snapshot
  acceptSessionInventory({
    type: 'stream.generation-inventory',
    sessionId: 'session-b',
    inventoryRevision: 1,
    unreconciledGenerations: [],
    activeGeneration: {
      generationId: 'gen-b',
      state: 'running',
      startedAt: 2000,
      headSeq: null,
      persistedProof: null,
    },
  });
  setSessionLiveView(
    { sessionId: 'session-b', generationId: 'gen-b' },
    1,
    {
      ...emptyStreamSnapshot('session-b', 2000),
      phase: 'active',
      pendingPermission: {
        permissionRequestId: 'perm-b',
        toolUseId: 'tool-b',
        toolName: 'Bash',
        toolInput: {},
      },
    },
  );
  acceptSessionSummarySnapshot({
    type: 'stream.summary-snapshot',
    sessionId: 'session-b',
    generationId: 'gen-b',
    summary: { phase: 'active', pendingPermission: true, pendingQuestions: 0 },
  });
  assert.equal(getSessionStreamSummaries().get('session-b')?.needsApproval, true);

  // Inventory switches to activeGeneration: null before stream.reconciled-ack arrives
  acceptSessionInventory({
    type: 'stream.generation-inventory',
    sessionId: 'session-b',
    inventoryRevision: 2,
    unreconciledGenerations: [],
    activeGeneration: null,
  });
  // Right-side alarm & active summary cleared immediately
  assert.equal(getSessionStreamSummaries().get('session-b')?.needsApproval, false);
  assert.equal(getSessionStreamSummaries().get('session-b')?.active, false);
  // Generation id MUST still be retained so stream.reconciled-ack matches and releases old snapshot
  assert.equal(getSessionGenerationId('session-b'), 'gen-b');

  notifySessionReconciled({ sessionId: 'session-b', generationId: 'gen-b' });
  assert.equal(getSessionGenerationId('session-b'), undefined);
  assert.equal(getSessionSnapshot('session-b'), null);

  // #331 startup window: startStream sets local active snapshot before POST registers generation
  setSessionSnapshot('session-new', 0, {
    ...emptyStreamSnapshot('session-new', 3000),
    phase: 'active',
  });
  assert.equal(getSessionStreamSummaries().get('session-new')?.active, true);

  // Empty rev-0 inventory arrives while POST is still in flight -> must NOT mark completed
  acceptSessionInventory({
    type: 'stream.generation-inventory',
    sessionId: 'session-new',
    inventoryRevision: 0,
    unreconciledGenerations: [],
    activeGeneration: null,
  });
  assert.equal(getSessionStreamSummaries().get('session-new')?.active, true);

  // Empty summary-sync must NOT clear a locally started session not yet synced from server
  acceptSessionSummarySync([]);
  assert.equal(getSessionStreamSummaries().get('session-new')?.active, true);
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
