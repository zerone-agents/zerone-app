import type { StreamRegistry } from '../stream-registry';
import { DataSendScheduler, type DataSocket, type DataPriority } from './data-send-scheduler';
import { encodeDeltaBatches } from './event-codec';
import { encodeSnapshot } from './snapshot-codec';
import type { StreamDeltaBatch, StreamIdentity, StreamResyncRequired, StreamSnapshotChunk } from './protocol';

type Registry = Pick<StreamRegistry, 'getReplay' | 'getSnapshot' | 'getSequence' | 'subscribeRuntime' | 'subscribeSignals'>;
type DataFrame = StreamDeltaBatch | StreamSnapshotChunk | StreamResyncRequired;
interface Subscription extends StreamIdentity {
  key: string;
  subscriptionEpoch: string;
  mode: 'foreground' | 'background';
  phase: 'live' | 'replaying' | 'resync';
  sentThrough: number;
  postReplayHead: number;
  transfer?: { iterator: Iterator<DataFrame>; head: number; replay: boolean };
  sending: boolean;
  urgent?: boolean;
  promotionSince?: number;
  timer?: ReturnType<typeof setTimeout>;
  stop: () => void;
  resync?: StreamResyncRequired;
}
const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256;
const sequence = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const keyOf = (value: StreamIdentity) => JSON.stringify([value.sessionId, value.generationId]);

/** One shared data connection. Only its scheduler writes frames, one bounded frame per subscription. */
export class StreamSyncServer {
  private subscriptions = new Map<string, Subscription>();
  private readonly scheduler: DataSendScheduler;
  private readonly drainTimer: ReturnType<typeof setInterval>;
  private unhealthySince: number | null = null;
  private disposed = false;

  constructor(private readonly registry: Registry, private readonly socket: DataSocket, private readonly onFailure: () => void) {
    this.scheduler = new DataSendScheduler(socket, Date.now, () => this.fail());
    this.drainTimer = setInterval(() => {
      if (socket.readyState !== 1) { this.fail(); return; }
      if (socket.bufferedAmount >= 256 * 1024) {
        this.unhealthySince ??= Date.now();
        if (Date.now() - this.unhealthySince >= 250) { this.fail(); return; }
      } else this.unhealthySince = null;
      if (this.scheduler.isStalled(1000)) { this.fail(); return; }
      for (const sub of this.subscriptions.values()) if (sub.resync) this.queueNext(sub);
      this.scheduler.pump();
    }, 25);
    this.drainTimer.unref?.();
  }

  handle(message: Record<string, unknown>): boolean {
    if (this.disposed || !id(message.sessionId) || !id(message.generationId) || !id(message.subscriptionEpoch)) return false;
    const identity = { sessionId: message.sessionId, generationId: message.generationId, subscriptionEpoch: message.subscriptionEpoch };
    const key = keyOf(identity);
    const current = this.subscriptions.get(key);
    if (message.type === 'stream.data-unsubscribe') {
      if (!current || current.subscriptionEpoch !== message.subscriptionEpoch) return false;
      this.remove(current); return true;
    }
    if (!sequence(message.sinceSeq)) return false;
    if (message.type === 'stream.set-mode') {
      if (!current || current.subscriptionEpoch !== message.subscriptionEpoch || !['foreground', 'background'].includes(String(message.mode))) return false;
      const promotion = current.mode === 'background' && message.mode === 'foreground';
      current.mode = message.mode as Subscription['mode'];
      this.scheduler.reprioritize(key, this.priority(current));
      if (current.timer) { clearTimeout(current.timer); current.timer = undefined; }
      if (promotion && current.phase !== 'resync') {
        // An already accepted frame must finish before capturing the healthy promotion head.
        current.promotionSince = message.sinceSeq;
        if (!current.sending) this.promote(current);
      } else if (!current.transfer) this.schedule(current);
      this.scheduler.pump();
      return true;
    }
    if (message.type === 'stream.catchup') {
      if (!current || current.subscriptionEpoch !== message.replacesSubscriptionEpoch || current.subscriptionEpoch === message.subscriptionEpoch) return false;
    } else if (message.type === 'stream.data-subscribe') {
      if (message.protocolVersion !== 2 || !['foreground', 'background'].includes(String(message.mode))) return false;
      if (current?.subscriptionEpoch === message.subscriptionEpoch) return true;
    } else return false;
    const mode = message.type === 'stream.catchup' ? current!.mode : message.mode as Subscription['mode'];
    if (current) this.remove(current);
    const sub: Subscription = { ...identity, key, mode, phase: 'replaying', sentThrough: message.sinceSeq,
      postReplayHead: this.registry.getSequence(identity.sessionId, identity.generationId), sending: false, stop: () => {} };
    this.subscriptions.set(key, sub);
    this.scheduler.replaceEpoch(key, identity.subscriptionEpoch);
    const stopRuntime = this.registry.subscribeRuntime(identity.sessionId, item => {
      sub.postReplayHead = Math.max(sub.postReplayHead, item.seq);
      if (sub.phase === 'live') this.schedule(sub);
    }, identity.generationId);
    const stopSignals = this.registry.subscribeSignals(identity.sessionId, signal => {
      if (signal.generationId !== identity.generationId || signal.action !== 'terminal') return;
      sub.postReplayHead = Math.max(sub.postReplayHead, signal.eventSeq);
      sub.urgent = true;
      if (sub.phase === 'live') this.schedule(sub, true);
    });
    sub.stop = () => { stopRuntime?.(); stopSignals(); };
    // Explicit catch-up is ALWAYS based on renderer appliedSeq, never old send callbacks.
    this.startTransfer(sub, message.sinceSeq, true);
    return true;
  }

  private current(sub: Subscription): boolean { return !this.disposed && this.subscriptions.get(sub.key) === sub; }
  private priority(sub: Subscription): DataPriority {
    return sub.mode === 'background' ? 'background' : sub.phase !== 'live' ? 'foreground-replay' : 'foreground-live';
  }

  private schedule(sub: Subscription, immediate = false): void {
    if (!this.current(sub) || sub.phase !== 'live' || sub.transfer || sub.sending || sub.postReplayHead <= sub.sentThrough) return;
    immediate ||= !!sub.urgent;
    if (immediate && sub.timer) { clearTimeout(sub.timer); sub.timer = undefined; }
    if (!sub.timer) sub.timer = setTimeout(() => {
      sub.timer = undefined;
      if (this.current(sub)) this.startTransfer(sub, sub.sentThrough, false);
    }, immediate ? 0 : sub.mode === 'foreground' ? 75 : 1000);
  }

  private promote(sub: Subscription): void {
    const since = Math.max(sub.promotionSince ?? 0, sub.sentThrough);
    sub.promotionSince = undefined;
    sub.transfer = undefined;
    this.startTransfer(sub, since, true);
  }

  private startTransfer(sub: Subscription, since: number, replay: boolean): void {
    if (!this.current(sub)) return;
    sub.phase = replay ? 'replaying' : 'live';
    sub.urgent = false;
    const identity = { sessionId: sub.sessionId, generationId: sub.generationId, subscriptionEpoch: sub.subscriptionEpoch };
    const log = this.registry.getReplay(sub.sessionId, sub.generationId, since);
    if (log) {
      sub.transfer = { iterator: encodeDeltaBatches(log.events, identity), head: log.headSeq, replay };
    } else {
      const snapshot = this.registry.getSnapshot(sub.sessionId, sub.generationId);
      if (!snapshot) { this.requireResync(sub, 'server-reset'); return; }
      const head = this.registry.getSequence(sub.sessionId, sub.generationId);
      sub.phase = 'replaying';
      sub.transfer = { iterator: encodeSnapshot(snapshot, identity, crypto.randomUUID(), head,
        since > head ? 'invalid-checkpoint' : 'retention-expired'), head, replay: true };
    }
    this.queueNext(sub);
  }

  private queueNext(sub: Subscription): void {
    if (!this.current(sub) || sub.sending) return;
    let frame: DataFrame;
    if (sub.resync) frame = sub.resync;
    else {
      const transfer = sub.transfer;
      if (!transfer) return;
      const next = transfer.iterator.next();
      if (next.done) {
        sub.sentThrough = transfer.head;
        sub.transfer = undefined;
        if (sub.promotionSince !== undefined) { this.promote(sub); return; }
        // Canonical retention is the bounded postReplay queue; a retention gap falls back to a snapshot.
        if (transfer.replay && sub.postReplayHead > sub.sentThrough) { this.startTransfer(sub, sub.sentThrough, true); return; }
        sub.phase = 'live';
        this.schedule(sub);
        return;
      }
      frame = next.value;
    }
    const accepted = this.scheduler.enqueue(sub.key, sub.subscriptionEpoch, this.priority(sub), frame, () => {
      if (!this.current(sub)) return;
      sub.sending = false;
      if (frame.type === 'stream.delta-batch' || (frame.type === 'stream.snapshot-chunk' && frame.partIndex === frame.partCount - 1)) sub.sentThrough = frame.throughSeq;
      if (frame.type === 'stream.resync-required') { sub.resync = undefined; return; }
      // Never abandon half of a snapshot under the same epoch during foreground promotion.
      if (sub.promotionSince !== undefined && frame.type === 'stream.delta-batch') { this.promote(sub); return; }
      this.queueNext(sub);
    });
    if (!accepted) {
      if (!sub.resync) this.requireResync(sub, 'backpressure');
      return;
    }
    sub.sending = true;
    this.scheduler.pump();
  }

  private requireResync(sub: Subscription, reason: StreamResyncRequired['reason']): void {
    sub.transfer = undefined;
    sub.phase = 'resync';
    sub.resync = { type: 'stream.resync-required', sessionId: sub.sessionId, generationId: sub.generationId,
      subscriptionEpoch: sub.subscriptionEpoch, reason };
    this.scheduler.replaceEpoch(sub.key, sub.subscriptionEpoch);
    this.queueNext(sub);
  }

  private remove(sub: Subscription): void {
    if (sub.timer) clearTimeout(sub.timer);
    sub.stop(); sub.transfer = undefined;
    this.subscriptions.delete(sub.key);
    this.scheduler.remove(sub.key);
  }

  private fail(): void { if (!this.disposed) { this.dispose(); this.onFailure(); } }
  dispose(): void {
    this.disposed = true;
    clearInterval(this.drainTimer);
    for (const sub of this.subscriptions.values()) this.remove(sub);
    this.scheduler.dispose();
  }
}
