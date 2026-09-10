import { encodedFrameBytes, MAX_DATA_FRAME_BYTES, validateSnapshotChunk,
  type StreamSnapshotChunk, type SnapshotAssemblyCursor } from './protocol';

type Identity = Pick<StreamSnapshotChunk, 'sessionId' | 'generationId' | 'subscriptionEpoch'>;
const PAYLOAD_CODE_UNITS = 8000;

/** JSON string escaping uses at most six bytes per UTF-16 code unit. */
export function* encodeSnapshot(snapshot: unknown, identity: Identity, snapshotId: string,
  throughSeq: number, reason: StreamSnapshotChunk['reason']): Generator<StreamSnapshotChunk> {
  const encoded = JSON.stringify(snapshot);
  if (encoded === undefined) throw new Error('Snapshot is not serializable');
  const partCount = Math.max(1, Math.ceil(encoded.length / PAYLOAD_CODE_UNITS));
  for (let partIndex = 0; partIndex < partCount; partIndex++) {
    const frame: StreamSnapshotChunk = {
      type: 'stream.snapshot-chunk', ...identity, snapshotId, throughSeq, reason, partIndex, partCount,
      encodedChunk: encoded.slice(partIndex * PAYLOAD_CODE_UNITS, (partIndex + 1) * PAYLOAD_CODE_UNITS),
    };
    if (encodedFrameBytes(frame) > MAX_DATA_FRAME_BYTES) throw new Error('Snapshot frame metadata exceeds budget');
    yield frame;
  }
}

/** Complete decoded values only; callers still validate the document schema before publication. */
export class SnapshotAssembly {
  private cursor: SnapshotAssemblyCursor | null = null;
  private parts: string[] = [];
  private bytes = 0;
  constructor(private readonly identity: Identity, private readonly maxBytes = 64 * 1024 * 1024) {}
  get bufferedBytes(): number { return this.bytes; }

  accept(value: unknown): unknown {
    try {
      if (!value || typeof value !== 'object') throw new Error('Invalid snapshot frame');
      const frame = value as StreamSnapshotChunk;
      const cursor = this.cursor ?? { ...this.identity, snapshotId: frame.snapshotId,
        throughSeq: frame.throughSeq, partCount: frame.partCount, nextPartIndex: 0 };
      if (!validateSnapshotChunk(value, cursor)) throw new Error('Invalid snapshot sequence or identity');
      // Account for both encoded bytes and UTF-16 storage; empty-part floods also consume budget.
      const bytes = Math.max(new TextEncoder().encode(frame.encodedChunk).byteLength, frame.encodedChunk.length * 2) + 64;
      if (this.bytes + bytes > this.maxBytes) throw new Error('Snapshot assembly exceeds budget');
      this.bytes += bytes;
      this.parts.push(frame.encodedChunk);
      this.cursor = { ...cursor, nextPartIndex: cursor.nextPartIndex + 1 };
      if (this.cursor.nextPartIndex !== cursor.partCount) return undefined;
      const decoded: unknown = JSON.parse(this.parts.join(''));
      this.reset();
      return decoded;
    } catch (error) {
      this.reset();
      throw error;
    }
  }

  reset(): void { this.cursor = null; this.parts = []; this.bytes = 0; }
}
