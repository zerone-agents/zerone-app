import type { SessionStreamSnapshot } from '@/types';
import { LiveStreamSync } from './sync-client';
import { reconcileGenerationCache } from './reconcile-cache';
import { acceptSessionInventory, acceptSessionSignal, notifySessionSignal, notifySessionReconciled, setSessionLiveView } from '../session-stream-store';
import type { StreamIdentity } from './protocol';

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
const minimumStarts = new Map<string, number>();
const listeners = new Set<() => void>();
let runtime: BrowserRuntime | null = null;
let selected: string | null = null;

class BrowserRuntime {
  readonly connections: Record<Role, Connection> = {
    control: { ws: null, connecting: false, attempt: 0 }, data: { ws: null, connecting: false, attempt: 0 },
  };
  private stopped = false;
  private hasConnected = false;
  readonly sync = new LiveStreamSync({
    sendControl: message => this.send('control', message), sendData: message => this.send('data', message),
    onInventory: inventory => acceptSessionInventory(inventory),
    onSummary: signal => { acceptSessionSignal(signal); if (signal.action === 'terminal') this.emit({ ...signal, type: 'terminal' }); },
    onNotification: signal => notifySessionSignal(signal),
    onView: (identity, snapshot, seq) => {
      if (snapshot.startedAt < (minimumStarts.get(identity.sessionId) ?? 0)) return;
      this.emit({ type: 'view', ...identity, snapshot, seq });
      setSessionLiveView(identity, seq, snapshot);
    },
    onEvents: (identity, events) => {
      for (const event of events) if (['mode_changed', 'task_update', 'status', 'assistant_uuid'].includes(event.type)) {
        this.emit({ type: 'event', ...identity, event: { ...event } });
      }
    },
    reconcile: reconcileGenerationCache,
    onReconciled: identity => {
      this.emit({ type: 'reconciled', ...identity });
      notifySessionReconciled(identity);
      this.releaseUnused(identity.sessionId);
    },
    onProtocolError: () => this.connections.control.ws?.close(),
  });

  private emit(message: LiveSessionMessage): void { for (const handler of [...(handlers.get(message.sessionId) ?? [])]) handler(message); }
  private send(role: Role, message: object): void {
    const ws = this.connections[role].ws;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
  }
  refresh(): void {
    this.sync.setSessions([...tracked]); this.foreground();
    void this.connect('control'); void this.connect('data');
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
    if (this.stopped || !tracked.size || connection.ws || connection.connecting) return;
    connection.connecting = true;
    try {
      const port = window.electronAPI?.env?.getWebSocketPort
        ? await window.electronAPI.env.getWebSocketPort() : parseInt(window.location.port || '3000', 10) + 1;
      if (this.stopped || !tracked.size) return;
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
    if (this.stopped || connection.retry || !tracked.size) return;
    connection.retry = setTimeout(() => {
      connection.retry = undefined; void this.connect(role);
    }, delays[Math.min(connection.attempt++, delays.length - 1)]);
  }
  releaseUnused(sessionId: string): void {
    if (handlers.has(sessionId) || this.sync.hasGenerations(sessionId)) return;
    tracked.delete(sessionId); minimumStarts.delete(sessionId);
    if (tracked.size) this.sync.setSessions([...tracked]);
    else { this.dispose(); if (runtime === this) runtime = null; }
  }
  dispose(): void {
    this.stopped = true; this.sync.dispose();
    for (const connection of Object.values(this.connections)) {
      if (connection.retry) clearTimeout(connection.retry);
      if (connection.stable) clearTimeout(connection.stable);
      if (connection.heartbeat) clearTimeout(connection.heartbeat);
      const ws = connection.ws; connection.ws = null; ws?.close();
    }
    this.changed();
  }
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
  if (minimumStartedAt === undefined) minimumStarts.delete(sessionId); else minimumStarts.set(sessionId, minimumStartedAt);
}
export function setLiveForeground(sessionId: string | null): void { selected = sessionId; runtime?.foreground(); }
export function hasLiveSubscriptions(): boolean { return tracked.size > 0; }
export function getLiveConnectionState(): 'connecting' | 'connected' | 'reconnecting' { return runtime?.state() ?? 'connecting'; }
export function subscribeLiveConnection(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener); }
export function disposeLiveRuntime(): void {
  runtime?.dispose(); runtime = null; handlers.clear(); tracked.clear(); minimumStarts.clear(); selected = null;
}
