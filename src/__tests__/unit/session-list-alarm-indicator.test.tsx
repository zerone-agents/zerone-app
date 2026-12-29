import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
import { ControlDelivery } from '../../lib/live-stream/control-delivery';
import { emptyStreamSnapshot } from '../../lib/live-stream/delta-reducer';
import { encodedFrameBytes, MAX_DATA_FRAME_BYTES } from '../../lib/live-stream/protocol';
import { WebSocket as NodeWebSocket, WebSocketServer } from 'ws';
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

test('SessionListItem hides alarm when neither approval nor question is pending and restores normal left indicators', () => {
  const idleHtml = renderItem({ needsApproval: false, hasPendingQuestion: false });
  assert.doesNotMatch(idleHtml, /role="status"/);

  const streamingHtml = renderItem({ isSessionStreaming: true, needsApproval: false, hasPendingQuestion: false });
  assert.doesNotMatch(streamingHtml, /role="status"/);
  assert.match(streamingHtml, /animate-ping rounded-full bg-status-warning/);

  const completedHtml = renderItem({ isSessionStreaming: false, needsApproval: false, hasPendingQuestion: false, hasCompletedResponse: true });
  assert.doesNotMatch(completedHtml, /role="status"/);
  assert.match(completedHtml, /rounded-full bg-status-success/);
});

test('SessionListItem replaces left indicator with ringing alarm for AskUserQuestion', () => {
  const streamingHtml = renderItem({
    isSessionStreaming: true,
    hasPendingQuestion: true,
  });
  assert.match(streamingHtml, /role="status"[^>]*aria-label="sessions\.pendingQuestion"/);
  assert.match(streamingHtml, /title="sessions\.pendingQuestion"/);
  assert.match(streamingHtml, /animate-alarm-ring/);
  // Orange breathing dot is replaced by the alarm indicator
  assert.doesNotMatch(streamingHtml, /animate-ping rounded-full bg-status-warning/);
  // Right-side hover-fade alarm slot is removed
  assert.doesNotMatch(streamingHtml, /group-hover:opacity-0 group-focus-within:opacity-0/);

  const completedHtml = renderItem({
    isSessionStreaming: false,
    needsApproval: false,
    hasPendingQuestion: true,
    hasCompletedResponse: true,
  });
  assert.match(completedHtml, /role="status"[^>]*aria-label="sessions\.pendingQuestion"/);
  assert.match(completedHtml, /animate-alarm-ring/);
  assert.doesNotMatch(completedHtml, /rounded-full bg-status-success/);
});

test('SessionListItem replaces left streaming dot with ringing alarm for ToolNeedApprove', () => {
  const html = renderItem({
    isSessionStreaming: true,
    needsApproval: true,
  });
  assert.match(html, /role="status"[^>]*aria-label="sessions\.pendingApproval"/);
  assert.match(html, /title="sessions\.pendingApproval"/);
  assert.match(html, /animate-alarm-ring/);
  assert.doesNotMatch(html, /animate-ping rounded-full bg-status-warning/);
});

test('SessionListItem combines label when both approval and question are pending', () => {
  const html = renderItem({
    isSessionStreaming: true,
    needsApproval: true,
    hasPendingQuestion: true,
  });
  assert.match(html, /role="status"[^>]*aria-label="sessions\.pendingApprovalAndQuestion"/);
  assert.match(html, /title="sessions\.pendingApprovalAndQuestion"/);
  assert.match(html, /animate-alarm-ring/);
});

test('SessionListItem alarm renders before title in left slot without right-side fade wrapper', () => {
  const html = renderItem({
    needsApproval: true,
  });
  const alarmIdx = html.indexOf('role="status"');
  const titleIdx = html.indexOf('Session s1');
  assert.ok(alarmIdx >= 0 && titleIdx > alarmIdx, 'expected alarm indicator before session title');
  assert.doesNotMatch(html, /group-hover:opacity-0 group-focus-within:opacity-0/);
});

test('globals.css defines alarm-ring keyframes, utility, and respects prefers-reduced-motion', () => {
  const globalsCss = fs.readFileSync(path.resolve(process.cwd(), 'src/app/globals.css'), 'utf8');
  assert.match(globalsCss, /@keyframes alarm-ring/);
  assert.match(globalsCss, /@utility animate-alarm-ring/);
  assert.match(globalsCss, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.animate-alarm-ring\s*\{\s*animation:\s*none;/);
});

test('SessionListItem alarm ignores stale needsApproval when hasPendingApproval is explicitly false', () => {
  const html = renderItem({
    isSessionStreaming: false,
    needsApproval: true, // stale PanelContext pendingApprovalSessionId
    hasPendingApproval: false,
    hasPendingQuestion: false,
  });
  // Ringing alarm MUST NOT render
  assert.doesNotMatch(html, /role="status"/);
  assert.doesNotMatch(html, /animate-alarm-ring/);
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

test('chunked stream.summary-sync stays under 64 KiB over real ControlDelivery + loopback WS (#336)', async () => {
  const snapshots: StreamSummarySnapshot[] = [];
  for (let i = 0; i < 360; i += 1) {
    const sessionId = `session-project-${String(i).padStart(4, '0')}-00000000-0000-4000-8000-000000000000`;
    const isPendingQuestion = i === 10 || i === 359;
    const isPendingApproval = i === 200 || i === 359;
    snapshots.push({
      type: 'stream.summary-snapshot',
      sessionId,
      generationId: `gen-${sessionId}`,
      summary: {
        phase: 'active',
        pendingPermission: isPendingApproval,
        pendingQuestions: isPendingQuestion ? 1 : 0,
      },
    });
  }

  const fakeStore = {
    subscribeInventory() { return () => {}; },
    listGenerationInventory(sessionId: string) {
      return {
        type: 'stream.generation-inventory' as const,
        sessionId,
        inventoryRevision: 0,
        activeGeneration: null,
        unreconciledGenerations: [],
      };
    },
    reconcileGeneration() { throw new Error('not used'); },
  } as unknown as StreamGenerationStore;

  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  const { port } = wss.address() as { port: number };

  let serverControl: StreamControlSession | undefined;
  let delivery: ControlDelivery | undefined;
  let closeCode: number | null = null;
  let syncApplyCount = 0;
  const receivedFrames: Array<{ type: string; bytes: number; totalChunks?: number; chunkIndex?: number }> = [];

  const sync = new LiveStreamSync({
    sendControl() {},
    sendData() {},
    onInventory: acceptSessionInventory,
    onSummary: acceptSessionSignal,
    onSummarySnapshot: acceptSessionSummarySnapshot,
    onSummarySync(items) {
      syncApplyCount += 1;
      acceptSessionSummarySync(items);
    },
    onNotification() {},
    onView() {},
    reconcile: async (proof) => proof,
  });

  wss.on('connection', (serverWs) => {
    delivery = new ControlDelivery(serverWs, () => serverWs.terminate());
    serverControl = new StreamControlSession(
      fakeStore,
      (payload) => delivery!.send(payload),
      {
        subscribeSignals() { return () => {}; },
        getSignals() { return []; },
        getAllSummarySnapshots() { return snapshots; },
      },
    );
    serverWs.on('message', (raw) => {
      serverControl!.handle(JSON.parse(raw.toString()) as Record<string, unknown>);
    });
  });

  const clientWs = new NodeWebSocket(`ws://127.0.0.1:${port}`);
  try {
    await new Promise<void>((resolve, reject) => {
      clientWs.once('open', resolve);
      clientWs.once('error', reject);
    });
    clientWs.on('close', (code) => { closeCode = code; });
    const done = new Promise<void>((resolve) => {
      clientWs.on('message', (raw) => {
        const text = raw.toString();
        const msg = JSON.parse(text) as { type: string; totalChunks?: number; chunkIndex?: number };
        receivedFrames.push({
          type: msg.type,
          bytes: encodedFrameBytes(msg),
          totalChunks: msg.totalChunks,
          chunkIndex: msg.chunkIndex,
        });
        assert.equal(sync.acceptControl(msg), true);
        if (syncApplyCount === 1) resolve();
      });
    });

    sync.setSummarySubscribed(true);
    sync.controlOpened();
    clientWs.send(JSON.stringify({ type: 'stream.summary-subscribe', protocolVersion: 2 }));

    await Promise.race([
      done,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out waiting for chunked summary-sync')), 3000)),
    ]);

    assert.equal(closeCode, null);
    assert.ok(receivedFrames.length > 1, `expected >1 chunk, got ${receivedFrames.length}`);
    for (const frame of receivedFrames) {
      assert.equal(frame.type, 'stream.summary-sync');
      assert.ok(frame.bytes <= MAX_DATA_FRAME_BYTES, `frame exceeded 64 KiB: ${frame.bytes}`);
    }
    // Applied ONCE atomically after all chunks arrived
    assert.equal(syncApplyCount, 1);

    const qId = 'session-project-0010-00000000-0000-4000-8000-000000000000';
    const aId = 'session-project-0200-00000000-0000-4000-8000-000000000000';
    const bothId = 'session-project-0359-00000000-0000-4000-8000-000000000000';
    assert.equal(getSessionStreamSummaries().get(qId)?.hasPendingQuestion, true);
    assert.equal(getSessionStreamSummaries().get(qId)?.needsApproval, false);
    assert.equal(getSessionStreamSummaries().get(aId)?.needsApproval, true);
    assert.equal(getSessionStreamSummaries().get(aId)?.hasPendingQuestion, false);
    assert.equal(getSessionStreamSummaries().get(bothId)?.needsApproval, true);
    assert.equal(getSessionStreamSummaries().get(bothId)?.hasPendingQuestion, true);

    // Incomplete old syncId is discarded cleanly when a new syncId completes
    sync.acceptControl({
      type: 'stream.summary-sync',
      syncId: 'stale-sync',
      chunkIndex: 0,
      totalChunks: 2,
      snapshots: [],
    });
    assert.equal(syncApplyCount, 1);
    sync.acceptControl({
      type: 'stream.summary-sync',
      syncId: 'fresh-sync',
      chunkIndex: 0,
      totalChunks: 1,
      snapshots: [snapshots[10]],
    });
    assert.equal(syncApplyCount, 2);
    assert.equal(getSessionStreamSummaries().get(qId)?.hasPendingQuestion, true);
    assert.equal(getSessionStreamSummaries().get(aId)?.needsApproval, false);
  } finally {
    sync.dispose();
    serverControl?.dispose();
    delivery?.dispose();
    clientWs.close();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
});

test('leaving last content session sends empty control-subscribe and drops server listeners without disconnecting (#337)', () => {
  const inventoryListeners = new Map<string, Set<(inventory: StreamGenerationInventory) => void>>();
  const signalListeners = new Map<string, Set<(signal: StreamSignal) => void>>();
  const globalSignalListeners = new Set<(signal: StreamSignal) => void>();

  const fakeStore = {
    subscribeInventory(sessionId: string, listener: (inventory: StreamGenerationInventory) => void) {
      let set = inventoryListeners.get(sessionId);
      if (!set) inventoryListeners.set(sessionId, set = new Set());
      set.add(listener);
      return () => set!.delete(listener);
    },
    listGenerationInventory(sessionId: string): StreamGenerationInventory {
      return {
        type: 'stream.generation-inventory',
        sessionId,
        inventoryRevision: 0,
        activeGeneration: null,
        unreconciledGenerations: [],
      };
    },
    reconcileGeneration() { throw new Error('not used'); },
  } as unknown as StreamGenerationStore;

  const sentControl: Array<Record<string, unknown>> = [];
  const serverSentSignals: StreamSignal[] = [];
  const serverRef: { current?: StreamControlSession } = {};

  const sync = new LiveStreamSync({
    sendControl(message) {
      const record = message as Record<string, unknown>;
      sentControl.push(record);
      serverRef.current?.handle(record);
    },
    sendData() {},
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
    (payload) => {
      if (payload.type === 'stream.signal') serverSentSignals.push(payload);
      sync.acceptControl(payload);
    },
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
      getAllSummarySnapshots() { return []; },
      getSignals() { return []; },
    },
  );
  serverRef.current = serverControl;

  try {
    // List enables independent summary subscription; user opens idle session C
    sync.setSummarySubscribed(true);
    sync.setSessions(['session-c']);
    sync.controlOpened();

    assert.equal(inventoryListeners.get('session-c')?.size, 1);
    assert.equal(signalListeners.get('session-c')?.size, 1);

    // User leaves C while summary subscription keeps control WS alive
    sync.setSessions([]);

    const lastControl = sentControl.at(-1);
    assert.deepEqual(lastControl, {
      type: 'stream.control-subscribe',
      protocolVersion: 2,
      sessionIds: [],
    });
    assert.equal(inventoryListeners.get('session-c')?.size ?? 0, 0);
    assert.equal(signalListeners.get('session-c')?.size ?? 0, 0);
    assert.equal(globalSignalListeners.size, 1);

    // Another client starts C and triggers a question -> summary still arrives, NO stream.signal
    const qSignal: StreamSignal = {
      ...makeSignal('session-c', { eventSeq: 1, kind: 'question', action: 'requested', pendingQuestions: 1 }),
      generationId: 'gen-c-remote',
    };
    for (const listener of signalListeners.get('session-c') ?? []) listener(qSignal);
    for (const listener of globalSignalListeners) listener(qSignal);

    assert.equal(serverSentSignals.length, 0);
    assert.equal(getSessionStreamSummaries().get('session-c')?.hasPendingQuestion, true);
  } finally {
    sync.dispose();
    serverControl.dispose();
  }
});

test('late in-flight valid stream.signal for unsubscribed session is ACKed without updating state or tripping timeout (#343)', () => {
  let failed = false;
  const sentControl: Array<Record<string, unknown>> = [];
  const summaryCalls: StreamSignal[] = [];
  const notificationCalls: StreamSignal[] = [];
  const delivery = new ControlDelivery(
    {
      readyState: 1,
      bufferedAmount: 0,
      send(_data, cb) { cb(); },
    },
    () => { failed = true; },
  );
  const sync = new LiveStreamSync({
    sendControl(message) {
      const record = message as Record<string, unknown>;
      sentControl.push(record);
      if (record.type === 'stream.signal-ack') {
        assert.equal(delivery.acknowledge(record), true);
      }
    },
    sendData() {},
    onSummary(signal) { summaryCalls.push(signal); },
    onSummarySnapshot: acceptSessionSummarySnapshot,
    onNotification(signal) { notificationCalls.push(signal); },
    onView() {},
    reconcile: async (proof) => proof,
  });

  try {
    sync.setSummarySubscribed(true);
    sync.setSessions(['session-c']);
    sync.controlOpened();
    sync.setSessions([]);

    const now = Date.now();
    const inFlight: StreamSignal = {
      ...makeSignal('session-c', { eventSeq: 1, kind: 'question', action: 'requested', pendingQuestions: 1 }),
      generationId: 'gen-c-late',
      emittedAt: now,
      deliveryDeadlineAt: now + 250,
    };
    delivery.send(inFlight);

    assert.equal(sync.acceptControl(inFlight), true);
    assert.equal(failed, false);
    assert.equal(summaryCalls.length, 0);
    assert.equal(notificationCalls.length, 0);
    assert.deepEqual(sentControl.at(-1), {
      type: 'stream.signal-ack',
      sessionId: 'session-c',
      generationId: 'gen-c-late',
      eventId: inFlight.eventId,
    });

    // Independent summary channel still updates C alarm normally
    sync.acceptControl({
      type: 'stream.summary-snapshot',
      sessionId: 'session-c',
      generationId: 'gen-c-late',
      summary: { phase: 'active', pendingPermission: false, pendingQuestions: 1 },
    });
    assert.equal(getSessionStreamSummaries().get('session-c')?.hasPendingQuestion, true);
  } finally {
    sync.dispose();
    delivery.dispose();
  }
});

test('ControlDelivery paces summary-sync chunks under bufferedAmount pressure and preserves concurrent summary-snapshot (#343)', () => {
  let failed = false;
  let bufferedAmount = 0;
  const sentChunks: Array<{ data: string; cb: (error?: Error) => void }> = [];
  const socket = {
    readyState: 1,
    get bufferedAmount() { return bufferedAmount; },
    send(data: string, cb: (error?: Error) => void) {
      bufferedAmount += Buffer.byteLength(data, 'utf8');
      sentChunks.push({ data, cb });
    },
  };
  const delivery = new ControlDelivery(socket, () => { failed = true; });
  const receivedSyncs: StreamSummarySnapshot[][] = [];
  const sync = new LiveStreamSync({
    sendControl() {},
    sendData() {},
    onSummary() {},
    onSummarySnapshot: acceptSessionSummarySnapshot,
    onSummarySync(items) {
      receivedSyncs.push(items);
      acceptSessionSummarySync(items);
    },
    onNotification() {},
    onView() {},
    reconcile: async (proof) => proof,
  });

  try {
    sync.setSummarySubscribed(true);
    sync.controlOpened();

    const makeSnapshot = (id: string, pendingPermission: boolean, pendingQuestions = 0): StreamSummarySnapshot => ({
      type: 'stream.summary-snapshot',
      sessionId: id,
      generationId: `gen-${id}`,
      summary: { phase: 'active', pendingPermission, pendingQuestions },
    });
    const filler = 'x'.repeat(120);
    const chunk0Items = Array.from({ length: 150 }, (_, i) => makeSnapshot(`s0-${i}-${filler}`, i === 0));
    const chunk1Items = [makeSnapshot('s-updated', false, 0)];

    delivery.send({ type: 'stream.summary-sync', syncId: 'sync-1', chunkIndex: 0, totalChunks: 2, snapshots: chunk0Items });
    delivery.send({ type: 'stream.summary-sync', syncId: 'sync-1', chunkIndex: 1, totalChunks: 2, snapshots: chunk1Items });

    // Only chunk 0 is in flight before callback drains
    assert.equal(sentChunks.length, 1);
    assert.equal(failed, false);

    const first = sentChunks.shift()!;
    sync.acceptControl(JSON.parse(first.data));
    // Simulate slow drain freeing buffer and firing send callback
    bufferedAmount = 0;
    first.cb();

    // A newer incremental summary-snapshot arrives while chunk 1 is still in flight
    sync.acceptControl(makeSnapshot('s-updated', true, 1));
    assert.equal(getSessionStreamSummaries().get('s-updated')?.needsApproval, true);
    assert.equal(getSessionStreamSummaries().get('s-updated')?.hasPendingQuestion, true);

    assert.equal(sentChunks.length, 1);
    const second = sentChunks.shift()!;
    sync.acceptControl(JSON.parse(second.data));
    bufferedAmount = 0;
    second.cb();

    assert.equal(failed, false);
    assert.equal(receivedSyncs.length, 1);
    // Newer incremental snapshot MUST NOT be overwritten by stale chunk 1 data
    assert.equal(getSessionStreamSummaries().get('s-updated')?.needsApproval, true);
    assert.equal(getSessionStreamSummaries().get('s-updated')?.hasPendingQuestion, true);
    assert.equal(getSessionStreamSummaries().get(`s0-0-${filler}`)?.needsApproval, true);
  } finally {
    sync.dispose();
    delivery.dispose();
  }
});

test('ControlDelivery keeps summary-snapshot strictly FIFO behind waiting summary-sync chunks (#349)', () => {
  let failed = false;
  // Simulate 4,096 B already buffered so chunk 0 (~64 KiB) cannot be written yet
  let bufferedAmount = 4096;
  const sentFrames: Array<{ data: string; cb: (error?: Error) => void }> = [];
  const socket = {
    readyState: 1,
    get bufferedAmount() { return bufferedAmount; },
    send(data: string, cb: (error?: Error) => void) {
      bufferedAmount += Buffer.byteLength(data, 'utf8');
      sentFrames.push({ data, cb });
    },
  };
  const delivery = new ControlDelivery(socket, () => { failed = true; });
  const sync = new LiveStreamSync({
    sendControl() {},
    sendData() {},
    onSummary() {},
    onSummarySnapshot: acceptSessionSummarySnapshot,
    onSummarySync: acceptSessionSummarySync,
    onNotification() {},
    onView() {},
    reconcile: async (proof) => proof,
  });

  try {
    sync.setSummarySubscribed(true);
    sync.controlOpened();

    const makeSnapshot = (id: string, pendingPermission: boolean, pendingQuestions = 0): StreamSummarySnapshot => ({
      type: 'stream.summary-snapshot',
      sessionId: id,
      generationId: `gen-${id}`,
      summary: { phase: 'active', pendingPermission, pendingQuestions },
    });
    const filler = 'x'.repeat(160);
    // Completed items + session A (initially pending question) => ~64 KiB frame (under MAX_DATA_FRAME_BYTES, waits for 1,024 B buffer)
    const initialItems = [
      ...Array.from({ length: 192 }, (_, i) => ({
        type: 'stream.summary-snapshot' as const,
        sessionId: `term-${String(i).padStart(4, '0')}-${filler}`,
        generationId: `gen-term-${i}`,
        summary: { phase: 'completed' as const, pendingPermission: false, pendingQuestions: 0 },
      })),
      makeSnapshot('session-a', false, 1),
    ];

    delivery.send({ type: 'stream.summary-sync', syncId: 'sync-initial', chunkIndex: 0, totalChunks: 1, snapshots: initialItems });
    // Nothing sent yet while waiting for 1,024 B buffer to drain
    assert.equal(sentFrames.length, 0);
    assert.equal(failed, false);

    // Before chunk 0 is sent: A clears question (reverse case!), then B gets new approval
    delivery.send(makeSnapshot('session-a', false, 0));
    delivery.send(makeSnapshot('session-b', true, 0));
    // Increments MUST NOT jump ahead of the waiting summary-sync chunk!
    assert.equal(sentFrames.length, 0);
    assert.equal(failed, false);

    // Drain initial buffer and flush FIFO strictly in capture order
    bufferedAmount = 0;
    delivery.send(makeSnapshot('session-c', false, 1));
    assert.equal(sentFrames.length, 1);
    const deliveredTypes: string[] = [];
    while (sentFrames.length > 0) {
      const frame = sentFrames.shift()!;
      const parsed = JSON.parse(frame.data) as { type: string };
      deliveredTypes.push(parsed.type);
      sync.acceptControl(parsed);
      bufferedAmount = 0;
      frame.cb();
    }

    assert.equal(failed, false);
    assert.deepEqual(deliveredTypes, [
      'stream.summary-sync',
      'stream.summary-snapshot',
      'stream.summary-snapshot',
      'stream.summary-snapshot',
    ]);
    // Final state reflects latest snapshots after old full sync
    assert.equal(getSessionStreamSummaries().get('session-a')?.hasPendingQuestion, false);
    assert.equal(getSessionStreamSummaries().get('session-b')?.needsApproval, true);
    assert.equal(getSessionStreamSummaries().get('session-c')?.hasPendingQuestion, true);
  } finally {
    sync.dispose();
    delivery.dispose();
  }
});

test('newer summary-sync batch replaces unsent old chunks without concurrent sends while old callback is in flight (#349)', () => {
  let failed = false;
  let bufferedAmount = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const sentFrames: Array<{ data: string; cb: (error?: Error) => void }> = [];
  const delivery = new ControlDelivery(
    {
      readyState: 1,
      get bufferedAmount() { return bufferedAmount; },
      send(data, cb) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        bufferedAmount += Buffer.byteLength(data, 'utf8');
        sentFrames.push({ data, cb });
      },
    },
    () => { failed = true; },
  );
  const sync = new LiveStreamSync({
    sendControl() {},
    sendData() {},
    onSummary() {},
    onSummarySnapshot: acceptSessionSummarySnapshot,
    onSummarySync: acceptSessionSummarySync,
    onNotification() {},
    onView() {},
    reconcile: async (proof) => proof,
  });

  try {
    sync.setSummarySubscribed(true);
    sync.controlOpened();

    const makeSnapshot = (id: string, pendingPermission: boolean, pendingQuestions = 0): StreamSummarySnapshot => ({
      type: 'stream.summary-snapshot',
      sessionId: id,
      generationId: `gen-${id}`,
      summary: { phase: 'active', pendingPermission, pendingQuestions },
    });

    // Old batch sync-1: chunk 0 enters flight, chunk 1 and stale snapshot stay queued
    delivery.send({ type: 'stream.summary-sync', syncId: 'sync-1', chunkIndex: 0, totalChunks: 2, snapshots: [makeSnapshot('old-s', true, 0)] });
    delivery.send({ type: 'stream.summary-sync', syncId: 'sync-1', chunkIndex: 1, totalChunks: 2, snapshots: [makeSnapshot('old-s2', false, 1)] });
    delivery.send(makeSnapshot('stale-snap', true, 0));
    assert.equal(sentFrames.length, 1);

    // While sync-1 chunk 0 callback has NOT returned, new full batch sync-2 arrives (2 chunks)
    delivery.send({ type: 'stream.summary-sync', syncId: 'sync-2', chunkIndex: 0, totalChunks: 2, snapshots: [makeSnapshot('new-a', false, 1)] });
    delivery.send({ type: 'stream.summary-sync', syncId: 'sync-2', chunkIndex: 1, totalChunks: 2, snapshots: [makeSnapshot('new-b', true, 0)] });
    // Followed by a newer snapshot captured AFTER sync-2
    delivery.send(makeSnapshot('new-b', false, 0));
    // Must NOT concurrently call socket.send while sync-1 chunk 0 is still in flight
    assert.equal(sentFrames.length, 1);
    assert.equal(maxInFlight, 1);

    // Drain in flight frames
    while (sentFrames.length > 0) {
      const frame = sentFrames.shift()!;
      sync.acceptControl(JSON.parse(frame.data));
      inFlight -= 1;
      bufferedAmount = 0;
      frame.cb();
    }

    assert.equal(failed, false);
    assert.equal(maxInFlight, 1);
    assert.equal(getSessionStreamSummaries().get('old-s')?.needsApproval ?? false, false);
    assert.equal(getSessionStreamSummaries().get('stale-snap')?.needsApproval ?? false, false);
    assert.equal(getSessionStreamSummaries().get('new-a')?.hasPendingQuestion, true);
    assert.equal(getSessionStreamSummaries().get('new-b')?.needsApproval, false);
  } finally {
    sync.dispose();
    delivery.dispose();
  }
});

test('unsubscribing session C clears its pending ACK timer without weakening still-subscribed session D (#354)', async () => {
  let failed = false;
  const fakeStore = {
    subscribeInventory() { return () => {}; },
    listGenerationInventory(sessionId: string): StreamGenerationInventory {
      return {
        type: 'stream.generation-inventory',
        sessionId,
        inventoryRevision: 0,
        activeGeneration: null,
        unreconciledGenerations: [],
      };
    },
    reconcileGeneration() { throw new Error('not used'); },
  } as unknown as StreamGenerationStore;

  const delivery = new ControlDelivery(
    { readyState: 1, bufferedAmount: 0, send(_data, cb) { cb(); } },
    () => { failed = true; },
  );
  const control = new StreamControlSession(
    fakeStore,
    (payload) => delivery.send(payload),
    { subscribeSignals() { return () => {}; }, getSignals() { return []; } },
    (sessionId) => delivery.clearSessionSignals(sessionId),
  );

  try {
    // Subscribe C and D; emit signals for both without sending ACKs
    control.handle({ type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: ['session-c', 'session-d'] });
    const now = Date.now();
    const signalC: StreamSignal = {
      ...makeSignal('session-c', { eventSeq: 1, kind: 'question', action: 'requested', pendingQuestions: 1 }),
      emittedAt: now,
      deliveryDeadlineAt: now + 200,
    };
    delivery.send(signalC);

    // Unsubscribe C (keeping D), then rapidly re-subscribe C
    control.handle({ type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: ['session-d'] });
    control.handle({ type: 'stream.control-subscribe', protocolVersion: 2, sessionIds: ['session-c', 'session-d'] });

    // C's old un-ACKed signal timer MUST have been cleared -> no failure after 250ms
    await new Promise((resolve) => setTimeout(resolve, 260));
    assert.equal(failed, false);

    // D is still subscribed -> un-ACKed signal for D MUST still trip timeout failure
    const signalD: StreamSignal = {
      ...makeSignal('session-d', { eventSeq: 1, kind: 'permission', action: 'requested', pendingPermission: true }),
      emittedAt: Date.now(),
      deliveryDeadlineAt: Date.now() + 80,
    };
    delivery.send(signalD);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(failed, true);
  } finally {
    control.dispose();
    delivery.dispose();
  }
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
