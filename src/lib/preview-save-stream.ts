import { createHash } from 'node:crypto';
import { mkdtemp, open, rmdir, statfs, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const FREE_SPACE_RESERVE = BigInt(128 * 1024 * 1024);
const SPACE_CHECK_INTERVAL = 8 * 1024 * 1024;
const WRITE_CHUNK_BYTES = 64 * 1024;
const UPLOAD_IDLE_TIMEOUT_MS = 30_000;
export class PreviewSaveSpaceError extends Error {}
export class PreviewSaveBusyError extends Error {}
const activeStreamsKey = Symbol.for('zerone.preview.active-save-streams.v1');
const globalState = globalThis as typeof globalThis & { [activeStreamsKey]?: { count: number } };
const activeStreams = globalState[activeStreamsKey] ??= { count: 0 };

async function readWithTimeout(reader: ReadableStreamDefaultReader<Uint8Array>, timeoutMs: number): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Upload timed out')), timeoutMs); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

/** Spool an already-authenticated UTF-8 upload to a private file, then remove it. */
export async function withPreviewSaveStream<T>(
  body: ReadableStream<Uint8Array>,
  expectedDigest: string,
  consume: (content: { fd: number; size: number }) => Promise<T>,
  tempRoot = os.tmpdir(),
  idleTimeoutMs = UPLOAD_IDLE_TIMEOUT_MS,
): Promise<T> {
  if (!/^[0-9a-f]{64}$/.test(expectedDigest)) throw new Error('Invalid upload digest');
  if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs <= 0) throw new Error('Invalid upload timeout');
  if (activeStreams.count >= 4) throw new PreviewSaveBusyError('Too many active save uploads');
  activeStreams.count++;
  try { return await spoolPreviewSaveStream(body, expectedDigest, consume, tempRoot, idleTimeoutMs); }
  finally { activeStreams.count--; }
}

async function spoolPreviewSaveStream<T>(
  body: ReadableStream<Uint8Array>, expectedDigest: string, consume: (content: { fd: number; size: number }) => Promise<T>,
  tempRoot: string, idleTimeoutMs: number,
): Promise<T> {
  const directory = await mkdtemp(path.join(tempRoot, 'zerone-preview-save-'));
  const file = path.join(directory, 'content');
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    handle = await open(file, 'wx+', 0o600);
    reader = body.getReader();
    const hash = createHash('sha256');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0, checkedAt = -SPACE_CHECK_INTERVAL;
    while (true) {
      const { done, value } = await readWithTimeout(reader, idleTimeoutMs);
      if (done) break;
      if (!Number.isSafeInteger(size + value.byteLength)) throw new Error('Invalid text upload');
      for (let offset = 0; offset < value.byteLength; offset += WRITE_CHUNK_BYTES) {
        const chunk = value.subarray(offset, offset + WRITE_CHUNK_BYTES);
        if (chunk.includes(0)) throw new Error('Invalid text upload');
        if (size - checkedAt >= SPACE_CHECK_INTERVAL) {
          const space = await statfs(directory, { bigint: true });
          if (space.bavail * space.bsize < FREE_SPACE_RESERVE + BigInt(SPACE_CHECK_INTERVAL)) throw new PreviewSaveSpaceError('Insufficient space for upload');
          checkedAt = size;
        }
        decoder.decode(chunk, { stream: true });
        hash.update(chunk);
        let written = 0;
        while (written < chunk.byteLength) {
          const result = await handle.write(chunk, written, chunk.byteLength - written, size + written);
          if (!result.bytesWritten) throw new Error('Unable to stage upload');
          written += result.bytesWritten;
        }
        size += chunk.byteLength;
      }
    }
    decoder.decode();
    if (hash.digest('hex') !== expectedDigest) throw new Error('Upload digest mismatch');
    return await consume({ fd: handle.fd, size });
  } catch (error) {
    await reader?.cancel().catch(() => {});
    throw error;
  } finally {
    reader?.releaseLock();
    try { await handle?.close(); }
    finally {
      await unlink(file).catch(() => {});
      await rmdir(directory).catch(() => {});
    }
  }
}
