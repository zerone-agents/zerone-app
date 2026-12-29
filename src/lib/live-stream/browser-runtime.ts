import type { SessionStreamSnapshot } from '@/types';
import { LiveStreamSync } from './sync-client';
import { reconcileGenerationCache, refreshInterruptedInput } from './reconcile-cache';
import { getPendingUserMessages } from '../session-cache';
import {
  acceptSessionInventory, acceptSessionSignal, acceptSessionSummarySnapshot, getSessionGenerationId, getSessionSequence, getSessionSnapshot,
  notifySessionSignal, notifySessionReconciled, setSessionLiveView,
} from '../session-stream-store';
import type { StreamGenerationInventory, StreamIdentity } from './protocol';

export type LiveSessionMessage = StreamIdentity & (
  { type: 'view'; snapshot: SessionStreamSnapshot; seq: number }
  | { type: 'event'; event: Record<string, unknown> }
  | { type: 'terminal' }
  | { type: 'reconciled' }
);
type Handler = (message: LiveSessionMessage) => void;
type Role = 'control' | 'data';
interface Connection {
  ws: WebSocket | null; connecting: boolean; attempt: number;
  retry?: ReturnType<typeof setTimeout>; stable?: ReturnType<typeof setTimeout>; heartbeat?: ReturnType<typeof setTimeout>;
}
const delays = [0, 100, 300, 1000, 2000, 4000, 8000];
const handlers = new Map<string, Set<Handler>>();
const tracked = new Set<string>();
const summaryObservers = new Map<symbol, Set<string>>();
const minimumStarts = new Map<string, number>();
const listeners = new Set<() => void>();
let runtime: BrowserRuntime | null = null;
let selected: string | null = null;

function allSummarySessions(): string[] {
  const merged = new Set<string>();
  for (const ids of summaryObservers.values()) for (const id of ids) merged.add(id);
  return [...merged];
}
function hasSummarySessions(): boolean {
  for (const ids of summaryObservers.values()) if (ids.size > 0) return true;
  return false;
}

class BrowserRuntime {
  readonly connections: Record<Role, Connection> = {
    control: { ws: null, connecting: false, attempt: 0 }, data: { ws: null, connecting: false, attempt: 0 },
  };
  private stopped = false;
  private hasConnected = false;
  private recoveries = new Map<string, AbortController>();
  readonly sync = new LiveStreamSync({
    sendControl: message => this.send('control', message), sendData: message => this.send('data', message),
    onInventory: inventory => this.acceptInventory(inventory),
    onSummary: signal => { acceptSessionSignal(signal); if (signal.action === 'terminal') this.emit({ ...signal, type: 'terminal' }); },
    onSummarySnapshot: snapshot => acceptSessionSummarySnapshot(snapshot),
    onNotification: signal => notifySessionSignal(signal),
    onView: (identity, snapshot, seq) => this.publishView(identity, snapshot, seq),
    onEvents: (identity, events) => {
      for (const event of events) if (['mode_changed', 'task_update', 'status', 'assistant_uuid'].includes(event.type)) {
        this.emit({ type: 'event', ...identity, event: { ...event } });
      }
    },
    reconcile: reconcileGenerationCache,
    onReconciled: identity => this.reconciled(identity),
    onProtocolError: () => this.connections.control.ws?.close(),
  });

  private publishView(identity: StreamIdentity, snapshot: SessionStreamSnapshot, seq: number): void {
    if (snapshot.startedAt < (minimumStarts.get(identity.sessionId) ?? 0)) return;
    this.emit({ type: 'view', ...identity, snapshot, seq });
    setSessionLiveView(identity, seq, snapshot);
  }
  cancelRecovery(sessionId: string): void {
    this.recoveries.get(sessionId)?.abort();
    this.recoveries.delete(sessionId);
  }
  private acceptInventory(inventory: StreamGenerationInventory): void {
    const { sessionId, activeGeneration: generation } = inventory;
    const current = getSessionGenerationId(sessionId);
    if (current !== generation?.generationId) this.cancelRecovery(sessionId);
    if (!generation?.recoveredInputId) return acceptSessionInventory(inventory);
    if (generation.startedAt < (minimumStarts.get(sessionId) ?? 0) || this.recoveries.has(sessionId)) return;
    const pending = getPendingUserMessages(sessionId).find(message => message.id === generation.recoveredInputId);
    if (!pending && current !== generation.generationId) return;
    const identity = { sessionId, generationId: generation.generationId };
    acceptSessionInventory(inventory);
    // Stop the original live view immediately, even if the history GET fails.
    const snapshot = getSessionSnapshot(sessionId);
    if (snapshot) this.publishView(identity, { ...snapshot, startedAt: generation.startedAt,
      phase: 'error', completedAt: generation.interruptedAt!, statusText: undefined,
      pendingPermission: null, permissionResolved: null, pendingQuestions: [],
      errorCode: snapshot.errorCode ?? (snapshot.error ? null : 'chat.error.responseInterrupted') }, getSessionSequence(sessionId));
    // Navigation may have acknowledged the early checkpoint before the reply
    // failed. Still fetch the terminal history for the active generation.
    const abort = new AbortController();
    this.recoveries.set(sessionId, abort);
    void refreshInterruptedInput(identity, generation.recoveredInputId, pending, abort.signal).then(updated => {
      if (updated && !abort.signal.aborted) this.reconciled(identity);
    }).catch(() => {
      // Keep the failed view and pending input for the next inventory or history load.
    }).finally(() => {
      if (this.recoveries.get(sessionId) !== abort) return;
      this.recoveries.delete(sessionId);
      this.releaseUnused(sessionId);
    });
  }
  private reconciled(identity: StreamIdentity): void {
    this.emit({ type: 'reconciled', ...identity });
    notifySessionReconciled(identity);
    this.releaseUnused(identity.sessionId);
  }
  private emit(message: LiveSessionMessage): void { for (const handler of [...(handlers.get(message.sessionId) ?? [])]) handler(message); }
  private send(role: Role, message: object): void {
    const ws = this.connections[role].ws;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }
  refresh(): void {
    this.sync.setSessions([...tracked]);
    this.sync.setSummarySessions(allSummarySessions());
    this.foreground();
    if (tracked.size || hasSummarySessions()) void this.connect('control');
    if (tracked.size) void this.connect('data');
  }
  foreground(): void { this.sync.setForeground(typeof document !== 'undefined' && document.visibilityState === 'hidden' ? null : selected); }
  private changed(): void { for (const listener of listeners) listener(); }
  state(): 'connecting' | 'connected' | 'reconnecting' {
    return this.connections.control.ws?.readyState === WebSocket.OPEN && this.connections.data.ws?.readyState === WebSocket.OPEN
      ? 'connected' : this.hasConnected ? 'reconnecting' : 'connecting';
  }
  private pingDeadline(connection: Connection): void {
    if (connection.heartbeat) clearTimeout(connection.heartbeat);
    connection.heartbeat = setTimeout(() => connection.ws?.close(), 15000);
  }
  private async connect(role: Role): Promise<void> {
    const connection = this.connections[role];
    const needed = role === 'control' ? (tracked.size > 0 || hasSummarySessions()) : tracked.size > 0;
    if (this.stopped || !needed || connection.ws || connection.connecting) return;
    connection.connecting = true;
    try {
      const port = window.electronAPI?.env?.getWebSocketPort
        ? await window.electronAPI.env.getWebSocketPort() : parseInt(window.location.port || '3000', 10) + 1;
      const stillNeeded = role === 'control' ? (tracked.size > 0 || hasSummarySessions()) : tracked.size > 0;
      if (this.stopped || !stillNeeded) return;
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      connection.ws = ws;
      ws.onopen = () => {
        if (connection.ws !== ws || this.stopped) return;
        this.hasConnected = true;
        connection.stable = setTimeout(() => { connection.attempt = 0; }, 5000);
        if (role === 'control') { this.pingDeadline(connection); this.sync.controlOpened(); }
        else this.sync.dataOpened();
        this.changed();
      };
      ws.onmessage = event => {
        if (connection.ws !== ws || this.stopped) return;
        try {
          const message: unknown = JSON.parse(String(event.data));
          if (message && typeof message === 'object' && 'type' in message && message.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong' })); if (role === 'control') this.pingDeadline(connection); return;
          }
          if (role === 'control') this.sync.acceptControl(message); else this.sync.acceptData(message);
        } catch { /* Malformed input cannot mutate the core's generation checkpoint. */ }
      };
      ws.onclose = () => {
        if (connection.ws !== ws) return;
        connection.ws = null;
        if (connection.stable) clearTimeout(connection.stable);
        if (connection.heartbeat) clearTimeout(connection.heartbeat);
        if (role === 'control') this.sync.controlClosed(); else this.sync.dataClosed();
        this.changed(); this.retry(role);
      };
      ws.onerror = () => ws.close();
    } catch { this.retry(role); }
    finally { connection.connecting = false; }
  }
  private retry(role: Role): void {
    const connection = this.connections[role];
    const needed = role === 'control' ? (tracked.size > 0 || hasSummarySessions()) : tracked.size > 0;
    if (this.stopped || connection.retry || !needed) return;
    connection.retry = setTimeout(() => {
      connection.retry = undefined; void this.connect(role);
    }, delays[Math.min(connection.attempt++, delays.length - 1)]);
  }
  releaseUnused(sessionId: string): void {
    if (handlers.has(sessionId) || this.sync.hasGenerations(sessionId) || this.recoveries.has(sessionId)) return;
    tracked.delete(sessionId); minimumStarts.delete(sessionId);
    if (tracked.size || hasSummarySessions()) {
      this.sync.setSessions([...tracked]);
      this.sync.setSummarySessions(allSummarySessions());
    } else { this.dispose(); if (runtime === this) runtime = null; }
  }
  dispose(): void {
    this.stopped = true; this.sync.dispose();
    for (const sessionId of this.recoveries.keys()) this.cancelRecovery(sessionId);
    for (const connection of Object.values(this.connections)) {
      if (connection.retry) clearTimeout(connection.retry);
      if (connection.stable) clearTimeout(connection.stable);
      if (connection.heartbeat) clearTimeout(connection.heartbeat);
      const ws = connection.ws; connection.ws = null; ws?.close();
    }
    this.changed();
  }
}

export function observeSessionSummaries(sessionIds: string[]): () => void {
  const token = Symbol('summary-observer');
  const next = new Set(sessionIds.filter(Boolean));
  if (next.size) {
    summaryObservers.set(token, next);
    runtime ??= new BrowserRuntime();
    runtime.refresh();
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (!summaryObservers.delete(token)) return;
    if (tracked.size || hasSummarySessions()) runtime?.refresh();
    else { runtime?.dispose(); runtime = null; }
  };
}
export function subscribeLiveSession(sessionId: string, handler: Handler): () => void {
  let group = handlers.get(sessionId);
  if (!group) handlers.set(sessionId, group = new Set());
  group.add(handler); tracked.add(sessionId);
  runtime ??= new BrowserRuntime(); runtime.refresh();
  let subscribed = true;
  return () => {
    if (!subscribed) return; subscribed = false;
    group.delete(handler); if (!group.size && handlers.get(sessionId) === group) handlers.delete(sessionId);
    runtime?.releaseUnused(sessionId);
  };
}
export function refreshLiveSession(): void { runtime?.refresh(); }
export function resetLiveSession(sessionId: string, minimumStartedAt?: number): void {
  runtime?.cancelRecovery(sessionId);
  if (minimumStartedAt === undefined) {
    minimumStarts.delete(sessionId);
    // The view may already have left while the recovery still held the session.
    if (tracked.has(sessionId)) runtime?.releaseUnused(sessionId);
  } else minimumStarts.set(sessionId, minimumStartedAt);
}
export function setLiveForeground(sessionId: string | null): void { selected = sessionId; runtime?.foreground(); }
export function hasLiveSubscriptions(): boolean { return tracked.size > 0; }
export function getLiveConnectionState(): 'connecting' | 'connected' | 'reconnecting' { return runtime?.state() ?? 'connecting'; }
export function subscribeLiveConnection(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener); }
export function disposeLiveRuntime(): void {
  runtime?.dispose(); runtime = null; handlers.clear(); tracked.clear(); summaryObservers.clear(); minimumStarts.clear(); selected = null;
}
