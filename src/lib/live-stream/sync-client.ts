import type { SessionStreamSnapshot } from '@/types';
import type { CanonicalRuntimeEvent } from '../stream-registry/types';
import { StreamDocument } from './delta-reducer';
import { SnapshotAssembly } from './snapshot-codec';
import { inventoryFingerprint, isGenerationInventory, isPersistedProof, isRecord, isStreamSignal, isSummarySnapshot, isSummarySync } from './control-validation';
import type { GenerationDescriptor, PersistedProof, StreamGenerationInventory, StreamIdentity, StreamSignal, StreamSummarySnapshot } from './protocol';
import { validateDeltaBatch } from './protocol';

interface Entry {
  document: StreamDocument;
  epoch: string;
  assembly: SnapshotAssembly;
  descriptor: GenerationDescriptor;
  notified: Set<string>;
  summarySeq: number;
  recoverAttempts: number;
  recoverTimer?: ReturnType<typeof setTimeout>;
  reconcileTimer?: ReturnType<typeof setTimeout>;
  reconcileAbort?: AbortController;
  proof?: PersistedProof;
  awaitingAck: boolean;
  interrupted?: boolean;
  ackTimer?: ReturnType<typeof setTimeout>;
}
export interface LiveStreamSyncOptions {
  sendControl: (message: object) => void;
  sendData: (message: object) => void;
  onView: (identity: StreamIdentity, snapshot: SessionStreamSnapshot, appliedSeq: number) => void;
  onSummary: (signal: StreamSignal) => void;
  onSummarySnapshot?: (snapshot: StreamSummarySnapshot) => void;
  onSummarySync?: (snapshots: StreamSummarySnapshot[]) => void;
  onInventory?: (inventory: StreamGenerationInventory) => void;
  onNotification: (signal: StreamSignal) => void;
  onEvents?: (identity: StreamIdentity, events: CanonicalRuntimeEvent[]) => void;
  /** Resolve only after exact-generation messages have replaced the corresponding cache. */
  reconcile: (proof: PersistedProof, signal: AbortSignal) => Promise<PersistedProof>;
  onReconciled?: (identity: StreamIdentity) => void;
  onProtocolError?: (reason: string) => void;
}
const keyOf = (identity: StreamIdentity) => JSON.stringify([identity.sessionId, identity.generationId]);
const sameProof = (a: PersistedProof, b: PersistedProof) => a.sessionId === b.sessionId && a.generationId === b.generationId
  && a.commitToken === b.commitToken && a.committedThroughSeq === b.committedThroughSeq;

/** Transport-independent generation documents. React only receives the active foreground view. */
export class LiveStreamSync {
  private entries = new Map<string, Entry>();
  private inventories = new Map<string, { revision: number; fingerprint: string }>();
  private active = new Map<string, string>();
  private sessions = new Set<string>();
  private summarySubscribed = false;
  private summarySyncAssembly: {
    syncId: string;
    totalChunks: number;
    chunks: Map<number, StreamSummarySnapshot[]>;
    newerSnapshots: Map<string, StreamSummarySnapshot>;
  } | null = null;
  private foreground: string | null = null;
  private controlConnected = false;
  private dataConnected = false;
  private disposed = false;
  constructor(private readonly options: LiveStreamSyncOptions) {}

  private sendControlSubscribe(): void {
    this.options.sendControl({
      type: 'stream.control-subscribe',
      protocolVersion: 2,
      sessionIds: [...this.sessions],
    });
  }
  private sendSummarySubscribe(): void {
    this.options.sendControl({
      type: 'stream.summary-subscribe',
      protocolVersion: 2,
    });
  }

  setSessions(sessionIds: string[]): void {
    if (this.disposed) return;
    const hadSessions = this.sessions.size > 0;
    this.sessions = new Set(sessionIds);
    for (const [key, entry] of this.entries) if (!this.sessions.has(entry.document.identity.sessionId)) this.remove(key, entry);
    for (const sessionId of this.inventories.keys()) {
      if (!this.sessions.has(sessionId)) {
        this.inventories.delete(sessionId);
        this.active.delete(sessionId);
      }
    }
    if (this.controlConnected && (this.sessions.size > 0 || (hadSessions && this.summarySubscribed))) {
      this.sendControlSubscribe();
    }
  }

  setSummarySubscribed(enabled: boolean): void {
    if (this.disposed) return;
    if (this.summarySubscribed === enabled) return;
    this.summarySubscribed = enabled;
    if (!enabled) this.summarySyncAssembly = null;
    if (this.controlConnected && enabled) this.sendSummarySubscribe();
  }

  setForeground(sessionId: string | null): void {
    if (this.disposed) return;
    this.foreground = sessionId;
    for (const entry of this.entries.values()) {
      if (this.dataConnected && entry.descriptor.state !== 'interrupted') this.options.sendData({ type: 'stream.set-mode', ...entry.document.identity,
        subscriptionEpoch: entry.epoch, sinceSeq: entry.document.appliedSeq, mode: this.mode(entry) });
    }
    const entry = sessionId ? this.getActiveEntry(sessionId) : undefined;
    if (entry) this.publish(entry);
  }

  controlOpened(): void {
    if (this.disposed) return;
    this.controlConnected = true;
    for (const entry of this.entries.values()) entry.summarySeq = -1;
    if (this.sessions.size > 0) this.sendControlSubscribe();
    if (this.summarySubscribed) this.sendSummarySubscribe();
    for (const entry of this.entries.values()) if (entry.awaitingAck) this.sendReconciled(entry);
  }
  controlClosed(): void {
    this.controlConnected = false;
    this.summarySyncAssembly = null;
  }
  dataOpened(): void {
    if (this.disposed) return;
    this.dataConnected = true;
    const entries = [...this.entries.values()].sort((a, b) => Number(this.mode(b) === 'foreground') - Number(this.mode(a) === 'foreground'));
    for (const entry of entries) this.subscribeData(entry);
  }
  dataClosed(): void {
    this.dataConnected = false;
    for (const entry of this.entries.values()) entry.epoch = crypto.randomUUID();
  }

  acceptControl(value: unknown): boolean {
    if (this.disposed || !isRecord(value)) return false;
    if (value.type === 'stream.generation-inventory') {
      if (!isGenerationInventory(value) || !this.sessions.has(value.sessionId)) return false;
      const previous = this.inventories.get(value.sessionId);
      const fingerprint = inventoryFingerprint(value);
      if (previous && value.inventoryRevision < previous.revision) return false;
      if (previous && value.inventoryRevision === previous.revision && fingerprint !== previous.fingerprint) {
        this.options.onProtocolError?.('Conflicting generation inventory revision'); return false;
      }
      this.inventories.set(value.sessionId, { revision: value.inventoryRevision, fingerprint });
      if (value.activeGeneration) this.active.set(value.sessionId, value.activeGeneration.generationId);
      else this.active.delete(value.sessionId);
      for (const entry of this.entries.values()) if (this.dataConnected && entry.descriptor.state !== 'interrupted' && entry.document.identity.sessionId === value.sessionId) {
        this.options.sendData({ type: 'stream.set-mode', ...entry.document.identity, subscriptionEpoch: entry.epoch,
          sinceSeq: entry.document.appliedSeq, mode: this.mode(entry) });
      }
      for (const descriptor of [...value.unreconciledGenerations, ...(value.activeGeneration ? [value.activeGeneration] : [])]) {
        const identity = { sessionId: value.sessionId, generationId: descriptor.generationId };
        const key = keyOf(identity);
        let entry = this.entries.get(key);
        // Local recovery comes from session history, not stream replay. Discard
        // the document so foreground changes cannot replay a restart error.
        if (descriptor.recoveredInputId) {
          if (entry) this.remove(key, entry);
          continue;
        }
        if (!entry) {
          const epoch = crypto.randomUUID();
          entry = { document: new StreamDocument(identity, descriptor.startedAt), epoch,
            assembly: new SnapshotAssembly({ ...identity, subscriptionEpoch: epoch }), descriptor,
            notified: new Set(), summarySeq: -1, recoverAttempts: 0, awaitingAck: false };
          this.entries.set(key, entry);
          if (this.dataConnected && !descriptor.persistedProof) this.subscribeData(entry);
        } else entry.descriptor = descriptor;
        if (descriptor.state === 'interrupted') {
          if (entry.recoverTimer) clearTimeout(entry.recoverTimer);
          entry.recoverTimer = undefined;
          entry.assembly.reset();
          if (!entry.interrupted) {
            entry.interrupted = true;
            if (this.dataConnected) this.options.sendData({ type: 'stream.data-unsubscribe', ...identity, subscriptionEpoch: entry.epoch });
            entry.epoch = crypto.randomUUID();
            entry.document.interrupt(descriptor.interruptedAt!);
          }
        }
        if (descriptor.persistedProof) this.persisted(entry, { ...identity, ...descriptor.persistedProof });
      }
      const active = this.getActiveEntry(value.sessionId);
      this.options.onInventory?.(value);
      if (active) this.publish(active);
      return true;
    }
    if (value.type === 'stream.summary-sync') {
      if (!isSummarySync(value) || !this.summarySubscribed) return false;
      if (!this.summarySyncAssembly || this.summarySyncAssembly.syncId !== value.syncId) {
        this.summarySyncAssembly = {
          syncId: value.syncId,
          totalChunks: value.totalChunks,
          chunks: new Map(),
          newerSnapshots: new Map(),
        };
      } else if (this.summarySyncAssembly.totalChunks !== value.totalChunks) {
        return false;
      }
      this.summarySyncAssembly.chunks.set(value.chunkIndex, value.snapshots);
      if (this.summarySyncAssembly.chunks.size === this.summarySyncAssembly.totalChunks) {
        const mergedBySession = new Map<string, StreamSummarySnapshot>();
        for (let i = 0; i < this.summarySyncAssembly.totalChunks; i += 1) {
          for (const snapshot of this.summarySyncAssembly.chunks.get(i) ?? []) {
            mergedBySession.set(snapshot.sessionId, snapshot);
          }
        }
        // Preserve any newer incremental snapshots received while this sync batch was in flight.
        for (const [sessionId, snapshot] of this.summarySyncAssembly.newerSnapshots) {
          mergedBySession.set(sessionId, snapshot);
        }
        this.summarySyncAssembly = null;
        this.options.onSummarySync?.([...mergedBySession.values()]);
      }
      return true;
    }
    if (value.type === 'stream.summary-snapshot') {
      if (!isSummarySnapshot(value)) return false;
      if (this.summarySubscribed || this.active.get(value.sessionId) === value.generationId) {
        if (this.summarySyncAssembly) {
          this.summarySyncAssembly.newerSnapshots.set(value.sessionId, value);
        }
        this.options.onSummarySnapshot?.(value);
      }
      return true;
    }
    if (value.type === 'stream.signal') {
      if (!isStreamSignal(value)) return false;
      const entry = this.entries.get(keyOf(value));
      if (!entry) {
        if (!this.sessions.has(value.sessionId)) {
          // Late in-flight signal for an already-unsubscribed session:
          // ACK to avoid tripping ControlDelivery's 250ms timeout, without updating state.
          this.options.sendControl({
            type: 'stream.signal-ack',
            sessionId: value.sessionId,
            generationId: value.generationId,
            eventId: value.eventId,
          });
          return true;
        }
        return false;
      }
      const interruption = value.reason === 'server-restart' && entry.descriptor.state === 'interrupted';
      if (entry.descriptor.state === 'interrupted' && !interruption) {
        this.options.sendControl({ type: 'stream.signal-ack', sessionId: value.sessionId, generationId: value.generationId, eventId: value.eventId });
        return true;
      }
      if (this.active.get(value.sessionId) === value.generationId) {
        if (interruption || value.eventSeq >= entry.summarySeq) { this.options.onSummary(value); entry.summarySeq = value.eventSeq; }
        if (value.action !== 'resolved' && !entry.notified.has(value.eventId)) {
          this.options.onNotification(value); entry.notified.add(value.eventId);
        }
      }
      else if (interruption && !entry.notified.has(value.eventId)) {
        this.options.onNotification(value); entry.notified.add(value.eventId);
      }
      this.options.sendControl({ type: 'stream.signal-ack', sessionId: value.sessionId, generationId: value.generationId, eventId: value.eventId });
      return true;
    }
    if (value.type === 'stream.persisted') {
      if (!isPersistedProof(value)) return false;
      const entry = this.entries.get(keyOf(value));
      if (!entry || entry.descriptor.state === 'interrupted') return false;
      this.persisted(entry, value); return true;
    }
    if (value.type === 'stream.reconciled-ack') {
      if (typeof value.sessionId !== 'string' || typeof value.generationId !== 'string'
        || !Number.isSafeInteger(value.reconciledAt) || (value.reconciledAt as number) < 0) return false;
      const identity = { sessionId: value.sessionId, generationId: value.generationId };
      const key = keyOf(identity); const entry = this.entries.get(key);
      if (!entry?.awaitingAck || !entry.proof || value.commitToken !== entry.proof.commitToken) return false;
      this.remove(key, entry);
      if (this.active.get(identity.sessionId) === identity.generationId) this.active.delete(identity.sessionId);
      this.options.onReconciled?.(identity);
      return true;
    }
    return false;
  }

  acceptData(value: unknown): boolean {
    if (this.disposed || !isRecord(value) || typeof value.sessionId !== 'string' || typeof value.generationId !== 'string') return false;
    const entry = this.entries.get(keyOf({ sessionId: value.sessionId, generationId: value.generationId }));
    if (!entry || entry.descriptor.state === 'interrupted' || value.subscriptionEpoch !== entry.epoch) return false;
    try {
      if (value.type === 'stream.delta-batch') {
        if (typeof value.throughSeq === 'number' && value.throughSeq <= entry.document.appliedSeq) {
          const validation = validateDeltaBatch(value, { ...entry.document.identity, subscriptionEpoch: entry.epoch, appliedSeq: entry.document.appliedSeq });
          if (validation.ok && validation.duplicate) return true;
        }
        if (entry.assembly.bufferedBytes) throw new Error('Delta interleaved with recovery snapshot');
        const events = entry.document.applyBatch(value, entry.epoch);
        entry.recoverAttempts = 0;
        if (events.length) { this.options.onEvents?.(entry.document.identity, events); this.publish(entry); }
      } else if (value.type === 'stream.snapshot-chunk') {
        const snapshot = entry.assembly.accept(value);
        if (snapshot !== undefined) {
          entry.document.replaceSnapshot(snapshot, value.throughSeq as number);
          entry.recoverAttempts = 0; this.publish(entry);
        }
      } else if (value.type === 'stream.resync-required') this.recover(entry);
      else return false;
      return true;
    } catch { this.recover(entry); return false; }
  }

  private mode(entry: Entry): 'foreground' | 'background' {
    const identity = entry.document.identity;
    return this.foreground === identity.sessionId && this.active.get(identity.sessionId) === identity.generationId ? 'foreground' : 'background';
  }
  private getActiveEntry(sessionId: string): Entry | undefined {
    const generationId = this.active.get(sessionId);
    return generationId ? this.entries.get(keyOf({ sessionId, generationId })) : undefined;
  }
  private publish(entry: Entry): void {
    if (entry.descriptor.persistedProof && entry.document.appliedSeq === 0) return;
    if (this.mode(entry) !== 'foreground') return;
    const snapshot = entry.document.view();
    // The durable inventory can arrive before replay reaches its terminal event.
    // Stop the running UI without inventing a timestamp or advancing content;
    // the canonical terminal event still supplies its exact outcome later.
    const awaitingTerminalReplay = (entry.descriptor.state === 'terminal-awaiting-persist'
      || entry.descriptor.state === 'persisted-awaiting-reconciliation')
      && (snapshot.phase === 'active' || snapshot.phase === 'reconnecting');
    const view: SessionStreamSnapshot = awaitingTerminalReplay
      ? { ...snapshot, phase: 'completed', statusText: undefined,
        pendingPermission: null, permissionResolved: null, pendingQuestions: [] }
      : snapshot;
    this.options.onView(entry.document.identity, view, entry.document.appliedSeq);
  }
  private subscribeData(entry: Entry): void {
    if (entry.descriptor.persistedProof || entry.descriptor.state === 'interrupted') return;
    if (entry.recoverTimer) clearTimeout(entry.recoverTimer);
    entry.recoverTimer = undefined;
    entry.epoch = crypto.randomUUID();
    entry.assembly = new SnapshotAssembly({ ...entry.document.identity, subscriptionEpoch: entry.epoch });
    this.options.sendData({ type: 'stream.data-subscribe', protocolVersion: 2, ...entry.document.identity,
      subscriptionEpoch: entry.epoch, sinceSeq: entry.document.appliedSeq, mode: this.mode(entry) });
  }
  private recover(entry: Entry): void {
    if (entry.recoverTimer || !this.dataConnected || entry.descriptor.state === 'interrupted') return;
    const replacesSubscriptionEpoch = entry.epoch;
    entry.epoch = crypto.randomUUID();
    entry.assembly = new SnapshotAssembly({ ...entry.document.identity, subscriptionEpoch: entry.epoch });
    const send = () => {
      entry.recoverTimer = undefined;
      if (this.dataConnected && this.entries.get(keyOf(entry.document.identity)) === entry) {
        this.options.sendData({ type: 'stream.catchup', ...entry.document.identity,
          subscriptionEpoch: entry.epoch, replacesSubscriptionEpoch, sinceSeq: entry.document.appliedSeq });
        this.options.sendData({ type: 'stream.set-mode', ...entry.document.identity,
          subscriptionEpoch: entry.epoch, sinceSeq: entry.document.appliedSeq, mode: this.mode(entry) });
      }
    };
    const delay = entry.recoverAttempts++ ? Math.min(2000, 100 * 2 ** Math.min(entry.recoverAttempts, 5)) : 0;
    if (delay) entry.recoverTimer = setTimeout(send, delay);
    else send();
  }

  private persisted(entry: Entry, proof: PersistedProof): void {
    if (entry.proof && !sameProof(entry.proof, proof)) { this.options.onProtocolError?.('Conflicting generation persistence proof'); return; }
    entry.proof = { sessionId: proof.sessionId, generationId: proof.generationId, committedThroughSeq: proof.committedThroughSeq, commitToken: proof.commitToken };
    if (entry.awaitingAck) { this.sendReconciled(entry); return; }
    if (entry.reconcileAbort || entry.reconcileTimer) return;
    const abort = new AbortController(); entry.reconcileAbort = abort;
    void Promise.resolve().then(() => this.options.reconcile(entry.proof!, abort.signal)).then(confirmed => {
      if (abort.signal.aborted || this.entries.get(keyOf(entry.document.identity)) !== entry) return;
      if (!isPersistedProof(confirmed) || !sameProof(proof, confirmed)) throw new Error('Reconciliation proof mismatch');
      entry.awaitingAck = true;
      this.sendReconciled(entry);
    }).catch(() => {
      if (!abort.signal.aborted) entry.reconcileTimer = setTimeout(() => {
        entry.reconcileTimer = undefined; this.persisted(entry, proof);
      }, 1000);
    }).finally(() => { if (entry.reconcileAbort === abort) entry.reconcileAbort = undefined; });
  }
  private sendReconciled(entry: Entry): void {
    if (this.controlConnected && entry.proof) {
      this.options.sendControl({ type: 'stream.reconciled', sessionId: entry.proof.sessionId,
        generationId: entry.proof.generationId, commitToken: entry.proof.commitToken });
      if (!entry.ackTimer) entry.ackTimer = setTimeout(() => {
        entry.ackTimer = undefined;
        if (this.entries.get(keyOf(entry.document.identity)) === entry) this.sendReconciled(entry);
      }, 1000);
    }
  }
  private remove(key: string, entry: Entry): void {
    if (this.dataConnected) this.options.sendData({ type: 'stream.data-unsubscribe', ...entry.document.identity, subscriptionEpoch: entry.epoch });
    if (entry.recoverTimer) clearTimeout(entry.recoverTimer);
    if (entry.reconcileTimer) clearTimeout(entry.reconcileTimer);
    if (entry.ackTimer) clearTimeout(entry.ackTimer);
    entry.reconcileAbort?.abort(); entry.assembly.reset(); this.entries.delete(key);
  }
  getDocument(identity: StreamIdentity): StreamDocument | undefined { return this.entries.get(keyOf(identity))?.document; }
  hasGenerations(sessionId: string): boolean { return [...this.entries.values()].some(entry => entry.document.identity.sessionId === sessionId); }
  dispose(): void {
    this.disposed = true;
    for (const [key, entry] of this.entries) this.remove(key, entry);
    this.inventories.clear(); this.active.clear(); this.sessions.clear();
    this.controlConnected = false; this.dataConnected = false;
  }
}
