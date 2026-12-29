import { encodedFrameBytes, MAX_DATA_FRAME_BYTES, type StreamSignal } from './protocol';

export const CONTROL_ACK_TIMEOUT_MS = 250;
export const CONTROL_BUFFER_LIMIT = 64 * 1024;
interface ControlSocket {
  readyState: number;
  bufferedAmount: number;
  send(data: string, callback: (error?: Error) => void): void;
}

/** A send callback is not delivery: only a renderer ACK clears the deadline. */
export class ControlDelivery {
  private pending = new Map<string, { signal: StreamSignal; deadline: number; timer: ReturnType<typeof setTimeout> }>();
  private summaryQueue: Array<{ kind: 'sync' | 'snapshot'; syncId?: string; message: object; bytes: number }> = [];
  private lastSummarySyncId: string | null = null;
  private summarySending = false;
  private summaryRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(private readonly socket: ControlSocket, private readonly onFailure: () => void) {}

  send(message: object): void {
    if (this.disposed) return;
    const bytes = encodedFrameBytes(message);
    if (bytes > MAX_DATA_FRAME_BYTES) { this.fail(); return; }
    if ('type' in message && message.type === 'stream.summary-sync') {
      const syncId = 'syncId' in message && typeof message.syncId === 'string' ? message.syncId : '';
      // The first chunk of a newer full summary-sync supersedes all earlier unsent
      // summary items (old sync chunks and snapshots captured before the new batch).
      // Keep summarySending intact if an old chunk's send callback is still in flight.
      if (syncId && syncId !== this.lastSummarySyncId) {
        this.lastSummarySyncId = syncId;
        this.summaryQueue.length = 0;
      }
      this.summaryQueue.push({ kind: 'sync', syncId, message, bytes });
      this.pumpSummaryQueue();
      return;
    }
    if ('type' in message && message.type === 'stream.summary-snapshot') {
      this.summaryQueue.push({ kind: 'snapshot', message, bytes });
      this.pumpSummaryQueue();
      return;
    }
    if (this.socket.readyState !== 1 || this.socket.bufferedAmount > CONTROL_BUFFER_LIMIT
      || this.socket.bufferedAmount + bytes > CONTROL_BUFFER_LIMIT) { this.fail(); return; }
    if ('type' in message && message.type === 'stream.signal') {
      const signal = message as StreamSignal;
      const remaining = Math.min(CONTROL_ACK_TIMEOUT_MS, signal.deliveryDeadlineAt - Date.now());
      if (remaining <= 0 || this.pending.size >= 1024) { this.fail(); return; }
      const existing = this.pending.get(signal.eventId);
      // Repeated subscribe cannot extend the delivery deadline of an outstanding event.
      if (!existing) {
        const timer = setTimeout(() => this.fail(), remaining);
        timer.unref?.();
        this.pending.set(signal.eventId, { signal, deadline: Date.now() + remaining, timer });
      }
    }
    try {
      this.socket.send(JSON.stringify(message), error => { if (error) this.fail(); });
    } catch { this.fail(); }
  }

  private pumpSummaryQueue(): void {
    if (this.disposed || this.summarySending || !this.summaryQueue.length) return;
    if (this.socket.readyState !== 1) { this.fail(); return; }
    const next = this.summaryQueue[0];
    if (this.socket.bufferedAmount > CONTROL_BUFFER_LIMIT
      || this.socket.bufferedAmount + next.bytes > CONTROL_BUFFER_LIMIT) {
      if (!this.summaryRetryTimer) {
        this.summaryRetryTimer = setTimeout(() => {
          this.summaryRetryTimer = null;
          this.pumpSummaryQueue();
        }, 10);
        this.summaryRetryTimer.unref?.();
      }
      return;
    }
    this.summaryQueue.shift();
    this.summarySending = true;
    try {
      this.socket.send(JSON.stringify(next.message), error => {
        if (error) { this.fail(); return; }
        this.summarySending = false;
        this.pumpSummaryQueue();
      });
    } catch { this.fail(); }
  }

  acknowledge(value: Record<string, unknown>): boolean {
    if (this.disposed || value.type !== 'stream.signal-ack' || typeof value.eventId !== 'string') return false;
    const entry = this.pending.get(value.eventId);
    if (!entry || value.sessionId !== entry.signal.sessionId || value.generationId !== entry.signal.generationId) return false;
    if (Date.now() >= entry.deadline) { this.fail(); return false; }
    clearTimeout(entry.timer);
    this.pending.delete(value.eventId);
    return true;
  }

  clearSessionSignals(sessionId: string): void {
    for (const [eventId, entry] of this.pending) {
      if (entry.signal.sessionId === sessionId) {
        clearTimeout(entry.timer);
        this.pending.delete(eventId);
      }
    }
  }

  private fail(): void {
    if (this.disposed) return;
    this.dispose();
    this.onFailure();
  }

  dispose(): void {
    this.disposed = true;
    this.summaryQueue.length = 0;
    this.lastSummarySyncId = null;
    this.summarySending = false;
    if (this.summaryRetryTimer) {
      clearTimeout(this.summaryRetryTimer);
      this.summaryRetryTimer = null;
    }
    for (const entry of this.pending.values()) clearTimeout(entry.timer);
    this.pending.clear();
  }
}
