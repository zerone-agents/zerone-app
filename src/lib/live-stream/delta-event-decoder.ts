import type { CanonicalRuntimeEvent } from '../stream-registry/types';
import { isCanonicalRuntimeEvent, validateDeltaBatch, type StreamCursor, type StreamDeltaBatch } from './protocol';

interface PartialEvent {
  id: string;
  nextPart: number;
  partCount: number;
  parts: string[];
  bytes: number;
}

/** Owns the unfinished fragment checkpoint. Rejected batches cannot advance it. */
export class DeltaEventDecoder {
  private partial: PartialEvent | null = null;
  constructor(private readonly maxEventBytes = 64 * 1024 * 1024) {}
  get bufferedBytes(): number { return this.partial?.bytes ?? 0; }

  accept(value: unknown, cursor: StreamCursor): { events: CanonicalRuntimeEvent[]; throughSeq: number } {
    const validation = validateDeltaBatch(value, cursor);
    if (!validation.ok) throw new Error('Invalid delta batch');
    if (validation.duplicate) return { events: [], throughSeq: cursor.appliedSeq };
    const batch = value as StreamDeltaBatch;
    let partial = this.partial ? { ...this.partial, parts: [...this.partial.parts] } : null;
    const events: CanonicalRuntimeEvent[] = [];
    for (const operation of batch.operations) {
      const { kind, payload } = operation;
      if (kind !== 'runtime_fragment') {
        if (partial) throw new Error('Interrupted runtime fragment');
        events.push({ ...payload, type: kind });
        continue;
      }
      partial ??= { id: payload.fragmentId!, nextPart: 0, partCount: payload.partCount!, parts: [], bytes: 0 };
      if (payload.fragmentId !== partial.id || payload.partIndex !== partial.nextPart || payload.partCount !== partial.partCount) {
        throw new Error('Invalid runtime fragment order');
      }
      partial.bytes += Math.max(payload.data.length * 2, new TextEncoder().encode(payload.data).byteLength) + 64;
      if (partial.bytes > this.maxEventBytes) throw new Error('Runtime fragment exceeds assembly budget');
      partial.parts.push(payload.data);
      partial.nextPart++;
      if (partial.nextPart === partial.partCount) {
        const event: unknown = JSON.parse(partial.parts.join(''));
        if (!isCanonicalRuntimeEvent(event)) throw new Error('Invalid reconstructed event');
        events.push(event);
        partial = null;
      }
    }
    this.partial = partial;
    return { events, throughSeq: validation.throughSeq };
  }

  reset(): void { this.partial = null; }
}
