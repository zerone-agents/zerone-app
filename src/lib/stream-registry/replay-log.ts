import type { RuntimeStreamEvent } from './types';
import { encodedFrameBytes } from '../live-stream/protocol';

export const REPLAY_MAX_BYTES = 8 * 1024 * 1024;
export const REPLAY_MAX_AGE_MS = 5 * 60 * 1000;
export interface ReplaySlice { headSeq: number; events: RuntimeStreamEvent[] }

/** A generation-local log. null means snapshot recovery is required, never partial replay. */
export class StreamReplayLog {
  private entries = new Map<number, { item: RuntimeStreamEvent; bytes: number; at: number }>();
  private headSeq = 0;
  private retainedBytes = 0;
  private readonly maxBytes: number;
  private readonly maxAgeMs: number;
  private readonly now: () => number;

  constructor(private readonly generationId: string, options: { maxBytes?: number; maxAgeMs?: number; now?: () => number } = {}) {
    this.maxBytes = options.maxBytes ?? REPLAY_MAX_BYTES;
    this.maxAgeMs = options.maxAgeMs ?? REPLAY_MAX_AGE_MS;
    this.now = options.now ?? Date.now;
    if (!Number.isSafeInteger(this.maxBytes) || this.maxBytes < 1
      || !Number.isFinite(this.maxAgeMs) || this.maxAgeMs < 0) throw new Error('Invalid replay limits');
  }

  get byteLength(): number { this.prune(); return this.retainedBytes; }

  append(item: RuntimeStreamEvent): void {
    if (item.generationId !== this.generationId || !Number.isSafeInteger(item.seq)
      || item.seq !== this.headSeq + 1) throw new Error('Noncontiguous generation event');
    const copy = structuredClone(item);
    const bytes = encodedFrameBytes(copy);
    this.entries.set(item.seq, { item: copy, bytes, at: this.now() });
    this.retainedBytes += bytes;
    this.headSeq = item.seq;
    this.prune();
  }

  replay(sinceSeq: number): ReplaySlice | null {
    this.prune();
    if (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0 || sinceSeq > this.headSeq) return null;
    if (sinceSeq === this.headSeq) return { headSeq: this.headSeq, events: [] };
    if (!this.entries.has(sinceSeq + 1)) return null;
    const events: RuntimeStreamEvent[] = [];
    for (let seq = sinceSeq + 1; seq <= this.headSeq; seq++) {
      const entry = this.entries.get(seq);
      if (!entry) return null;
      events.push(structuredClone(entry.item));
    }
    return { headSeq: this.headSeq, events };
  }

  private prune(): void {
    const cutoff = this.now() - this.maxAgeMs;
    for (const [seq, entry] of this.entries) {
      if (this.retainedBytes <= this.maxBytes && entry.at >= cutoff) break;
      this.retainedBytes -= entry.bytes;
      this.entries.delete(seq);
    }
  }
}
