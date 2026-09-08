import { MAX_DATA_FRAME_BYTES } from './protocol';

export type DataPriority = 'foreground-replay' | 'foreground-live' | 'background';
export interface DataSocket {
  readonly bufferedAmount: number;
  readonly readyState: number;
  send(data: string, callback: (error?: Error) => void): void;
}
interface Frame {
  key: string; epoch: string; priority: DataPriority; encoded: string; bytes: number; at: number;
  complete?: (error?: Error) => void;
}
const CONNECTION_BUDGET = 4 * 1024 * 1024;
const SUBSCRIPTION_BUDGET = 1024 * 1024;
const SOFT_BUFFER_BYTES = 64 * 1024;

/** Sole data writer. Owner calls pump on enqueue batches and on a transport drain/timer. */
export class DataSendScheduler {
  private queues = new Map<string, Frame[]>();
  private epochs = new Map<string, string>();
  private deficits = new Map<string, number>();
  private inFlight = false;
  private disposed = false;
  private bytes = 0;
  private lastWasAged = false;
  private backgroundTurn: string | undefined;
  private lastProgressAt = 0;
  constructor(private readonly socket: DataSocket, private readonly now: () => number = Date.now,
    private readonly onTransportError: (error: Error) => void = () => {}) {}

  get queuedBytes(): number { return this.bytes; }
  isStalled(timeoutMs: number): boolean {
    return (this.inFlight || this.bytes > 0) && this.now() - this.lastProgressAt >= timeoutMs;
  }

  reprioritize(key: string, priority: DataPriority): void {
    for (const frame of this.queues.get(key) ?? []) frame.priority = priority;
  }

  remove(key: string): void {
    this.replaceEpoch(key, '');
    this.epochs.delete(key);
  }

  replaceEpoch(key: string, epoch: string): void {
    for (const frame of this.queues.get(key) ?? []) this.bytes -= frame.bytes;
    this.queues.delete(key);
    this.deficits.delete(key);
    if (this.backgroundTurn === key) this.backgroundTurn = undefined;
    this.epochs.set(key, epoch);
  }

  enqueue(key: string, epoch: string, priority: DataPriority, value: unknown, complete?: (error?: Error) => void): boolean {
    if (this.disposed || this.epochs.get(key) !== epoch) return false;
    let encoded: string;
    try { encoded = JSON.stringify(value); } catch { return false; }
    if (encoded === undefined) return false;
    const bytes = new TextEncoder().encode(encoded).byteLength;
    const queue = this.queues.get(key) ?? [];
    const sessionBytes = queue.reduce((total, frame) => total + frame.bytes, 0);
    if (bytes > MAX_DATA_FRAME_BYTES || this.bytes + bytes > CONNECTION_BUDGET
      || sessionBytes + bytes > SUBSCRIPTION_BUDGET) return false;
    if (!this.inFlight && !this.bytes) this.lastProgressAt = this.now();
    queue.push({ key, epoch, priority, encoded, bytes, at: this.now(), complete });
    this.queues.set(key, queue);
    this.bytes += bytes;
    return true;
  }

  pump(): void {
    if (this.disposed || this.inFlight || this.socket.readyState !== 1
      || this.socket.bufferedAmount >= SOFT_BUFFER_BYTES) return;
    const heads = [...this.queues.values()].flatMap(queue => queue[0] ? [queue[0]] : []);
    const replay = heads.find(frame => frame.priority === 'foreground-replay');
    const live = heads.find(frame => frame.priority === 'foreground-live');
    const aged = !this.lastWasAged
      ? heads.find(frame => frame.priority === 'background' && this.now() - frame.at >= 1000) : undefined;
    const frame = replay ?? aged ?? live ?? this.nextBackground(heads);
    if (!frame) return;
    this.lastWasAged = frame === aged;
    const queue = this.queues.get(frame.key)!;
    queue.shift();
    this.queues.delete(frame.key);
    if (queue.length) this.queues.set(frame.key, queue);
    this.bytes -= frame.bytes;
    if (this.epochs.get(frame.key) !== frame.epoch) { this.pump(); return; }
    this.inFlight = true;
    let settled = false;
    let sending = true;
    const done = (error?: Error) => {
      if (settled) return;
      settled = true;
      this.lastProgressAt = this.now();
      this.inFlight = false;
      if (this.disposed) return;
      if (error) {
        this.dispose();
        this.onTransportError(error);
        return;
      }
      const advance = () => {
        if (this.disposed) return;
        if (this.epochs.get(frame.key) === frame.epoch) frame.complete?.();
        this.pump();
      };
      if (sending) queueMicrotask(advance);
      else advance();
    };
    try { this.socket.send(frame.encoded, done); } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)));
    }
    sending = false;
  }

  private nextBackground(heads: Frame[]): Frame | undefined {
    const frames = heads.filter(frame => frame.priority === 'background');
    if (!frames.length) { this.backgroundTurn = undefined; return undefined; }
    let index = frames.findIndex(frame => frame.key === this.backgroundTurn);
    if (index < 0) { index = 0; this.backgroundTurn = undefined; }
    // Four quanta cover the largest legal frame. Continue a turn while its byte credit remains.
    for (let attempt = 0; attempt < frames.length * 5; attempt++) {
      const frame = frames[index];
      let credit = this.deficits.get(frame.key) ?? 0;
      if (this.backgroundTurn !== frame.key) credit += 16 * 1024;
      this.backgroundTurn = frame.key;
      if (credit >= frame.bytes) {
        this.deficits.set(frame.key, credit - frame.bytes);
        return frame;
      }
      this.deficits.set(frame.key, credit);
      this.backgroundTurn = undefined;
      index = (index + 1) % frames.length;
    }
    return undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.queues.clear(); this.epochs.clear(); this.deficits.clear(); this.bytes = 0;
  }
}
