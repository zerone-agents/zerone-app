import type { StreamGenerationStore } from '../db/stream-generations';
import { encodedFrameBytes, MAX_DATA_FRAME_BYTES, type StreamGenerationInventory, type StreamReconciledAck, type StreamSignal, type StreamPersisted, type StreamSummarySnapshot, type StreamSummarySync } from './protocol';
import type { StreamRegistry } from '../stream-registry';
import { createHash, randomUUID } from 'node:crypto';

type ControlMessage = StreamGenerationInventory | StreamReconciledAck | StreamSignal | StreamPersisted | StreamSummarySnapshot | StreamSummarySync;

function chunkSummarySync(snapshots: StreamSummarySnapshot[], syncId = randomUUID()): StreamSummarySync[] {
  if (snapshots.length === 0) {
    return [{ type: 'stream.summary-sync', syncId, chunkIndex: 0, totalChunks: 1, snapshots: [] }];
  }
  const chunks: StreamSummarySnapshot[][] = [];
  let current: StreamSummarySnapshot[] = [];
  for (const snapshot of snapshots) {
    const candidate: StreamSummarySync = {
      type: 'stream.summary-sync',
      syncId,
      chunkIndex: chunks.length,
      totalChunks: 999_999,
      snapshots: [...current, snapshot],
    };
    if (current.length > 0 && encodedFrameBytes(candidate) > MAX_DATA_FRAME_BYTES) {
      chunks.push(current);
      current = [snapshot];
    } else {
      current.push(snapshot);
    }
  }
  if (current.length > 0) chunks.push(current);
  const totalChunks = chunks.length;
  return chunks.map((items, chunkIndex) => ({
    type: 'stream.summary-sync',
    syncId,
    chunkIndex,
    totalChunks,
    snapshots: items,
  }));
}

/** One control connection. SQLite is authoritative, including after renderer restart. */
export class StreamControlSession {
  private subscriptions = new Map<string, () => void>();
  private summaryUnsubscribe: (() => void) | null = null;
  private disposed = false;

  constructor(
    private readonly store: StreamGenerationStore,
    private readonly send: (message: ControlMessage) => void,
    private readonly registry?: Pick<StreamRegistry, 'subscribeSignals' | 'getSignals'>
      & Partial<Pick<StreamRegistry, 'getSnapshot' | 'subscribeAllSignals' | 'getAllSummarySnapshots'>>,
    private readonly onSessionUnsubscribed?: (sessionId: string) => void,
  ) {}

  handle(value: Record<string, unknown>): boolean {
    if (this.disposed) return false;
    if (value.type === 'stream.summary-subscribe') {
      if (value.protocolVersion !== 2) return false;
      if (!this.summaryUnsubscribe && this.registry?.subscribeAllSignals) {
        this.summaryUnsubscribe = this.registry.subscribeAllSignals(signal => {
          if (this.disposed) return;
          this.send({
            type: 'stream.summary-snapshot',
            sessionId: signal.sessionId,
            generationId: signal.generationId,
            summary: signal.summary,
          });
        });
      }
      const snapshots = this.registry?.getAllSummarySnapshots?.() ?? [];
      for (const frame of chunkSummarySync(snapshots)) {
        if (this.disposed) return true;
        this.send(frame);
      }
      return true;
    }
    if (value.type === 'stream.control-subscribe') {
      if (value.protocolVersion !== 2 || !Array.isArray(value.sessionIds)
        || value.sessionIds.length > 1024
        || !value.sessionIds.every(id => typeof id === 'string' && id.length > 0 && id.length <= 1024)) return false;
      const ids = new Set(value.sessionIds as string[]);
      for (const [id, stop] of this.subscriptions) {
        if (!ids.has(id)) {
          stop();
          this.subscriptions.delete(id);
          this.onSessionUnsubscribed?.(id);
        }
      }
      for (const id of ids) {
        if (this.disposed) return true;
        if (!this.subscriptions.has(id)) {
          const stopInventory = this.store.subscribeInventory(id, inventory => {
            if (!this.disposed && this.subscriptions.has(id)) this.publishInventory(inventory, false);
          });
          const stopSignals = this.registry?.subscribeSignals(id, signal => {
            if (!this.disposed && this.subscriptions.has(id)) this.send(signal);
          });
          this.subscriptions.set(id, () => { stopInventory(); stopSignals?.(); });
        }
        // Subscribe before reading: no lifecycle change can fall between read and listener setup.
        this.publishInventory(this.store.listGenerationInventory(id), true);
      }
      return true;
    }
    if (value.type === 'stream.reconciled') {
      if (typeof value.sessionId !== 'string' || !this.subscriptions.has(value.sessionId)
        || typeof value.generationId !== 'string' || !value.generationId
        || typeof value.commitToken !== 'string' || !value.commitToken) return false;
      // Persist before ACK. Duplicate requests receive the same durable acknowledgement.
      const ack = this.store.reconcileGeneration(value.sessionId, value.generationId, value.commitToken);
      this.send(ack);
      return true;
    }
    return false;
  }

  private publishInventory(inventory: StreamGenerationInventory, reconstruct: boolean): void {
    this.send(inventory);
    const generations = [...inventory.unreconciledGenerations, ...(inventory.activeGeneration ? [inventory.activeGeneration] : [])];
    for (const generation of generations) {
      if (this.disposed) return;
      if (generation.state === 'interrupted') {
        // Recovery is already represented in history. Do not synthesize a second error.
        if (generation.recoveredInputId) continue;
        const eventId = createHash('sha256').update(JSON.stringify([inventory.sessionId, generation.generationId, 'server-restart'])).digest('hex');
        this.send({ type: 'stream.signal', sessionId: inventory.sessionId, generationId: generation.generationId,
          eventId, eventSeq: generation.headSeq ?? 0, kind: 'failed', action: 'terminal', reason: 'server-restart',
          emittedAt: generation.interruptedAt!, deliveryDeadlineAt: Date.now() + 250,
          summary: { phase: 'error', pendingPermission: false, pendingQuestions: 0 } });
        continue;
      }
      if (reconstruct) {
        const snapshot = this.registry?.getSnapshot?.(inventory.sessionId, generation.generationId);
        if (snapshot) {
          const phase = snapshot.phase === 'reconnecting' ? 'active' : snapshot.phase;
          this.send({
            type: 'stream.summary-snapshot',
            sessionId: inventory.sessionId,
            generationId: generation.generationId,
            summary: {
              phase,
              pendingPermission: phase === 'active' && !!snapshot.pendingPermission && !snapshot.permissionResolved,
              pendingQuestions: phase === 'active' ? snapshot.pendingQuestions.length : 0,
            },
          });
        }
        for (const signal of this.registry?.getSignals(inventory.sessionId, generation.generationId) ?? []) this.send(signal);
      }
      if (generation.persistedProof) this.send({
        type: 'stream.persisted', sessionId: inventory.sessionId, generationId: generation.generationId,
        ...generation.persistedProof,
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.summaryUnsubscribe?.();
    this.summaryUnsubscribe = null;
    for (const stop of this.subscriptions.values()) stop();
    this.subscriptions.clear();
  }
}
