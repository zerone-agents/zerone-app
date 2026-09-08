import type { AgentRuntimeEvent } from '@/types';
import type { RuntimeStreamEvent } from '../stream-registry/types';
import { encodedFrameBytes, MAX_DATA_FRAME_BYTES, type StreamDeltaBatch, type StreamIdentity } from './protocol';

/** Preserve original event boundaries (notably tool_output JSON/progress and newline semantics). */
export function encodeRuntimeEvent(event: AgentRuntimeEvent, generationId: string, startedAt: number, firstSeq: number): RuntimeStreamEvent[] {
  const encoded = JSON.stringify(event);
  if (encoded.length <= 8000) return [{ generationId, startedAt, seq: firstSeq, event }];
  const partCount = Math.ceil(encoded.length / 8000);
  return Array.from({ length: partCount }, (_, partIndex) => ({
    generationId, startedAt, seq: firstSeq + partIndex,
    event: { type: 'runtime_fragment', fragmentId: `${generationId}:${firstSeq}`, partIndex, partCount,
      data: encoded.slice(partIndex * 8000, (partIndex + 1) * 8000) },
  }));
}

/** Keep every sequence item; packing payloads never erases structural event boundaries. */
export function* encodeDeltaBatches(events: RuntimeStreamEvent[], identity: StreamIdentity & { subscriptionEpoch: string }): Generator<StreamDeltaBatch> {
  let batch: StreamDeltaBatch | null = null;
  let operationBytes = 0;
  for (const item of events) {
    if (item.generationId !== identity.generationId || (batch && item.seq !== batch.throughSeq + 1)) throw new Error('Noncontiguous delta input');
    const { type: kind, ...payload } = item.event;
    const operation = { fromSeq: item.seq, throughSeq: item.seq, kind, payload };
    let header: StreamDeltaBatch = batch
      ? { ...batch, throughSeq: item.seq, operations: [] }
      : { type: 'stream.delta-batch', ...identity, fromSeq: item.seq, throughSeq: item.seq, operations: [operation] };
    header.operations = [];
    const bytes = encodedFrameBytes(operation);
    if (batch && encodedFrameBytes(header) + operationBytes + bytes + 1 > MAX_DATA_FRAME_BYTES) {
      yield batch;
      batch = null;
      operationBytes = 0;
      header = { ...header, fromSeq: item.seq };
    }
    if (!batch) {
      if (encodedFrameBytes(header) + bytes > MAX_DATA_FRAME_BYTES) throw new Error('Canonical operation exceeds frame budget');
      batch = header;
    }
    operationBytes += bytes + (batch.operations.length ? 1 : 0);
    batch.operations.push(operation);
    batch.throughSeq = item.seq;
  }
  if (batch) yield batch;
}
