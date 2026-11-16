import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { MAX_TAR_CONTAINER_BYTES } from './preview-archive-budget';

/** Decompress gzip under an actual-output cap. TAR contents still need separate validation. */
export async function decompressPreviewGzip(input: Buffer, maxBytes: number, onChunk?: (size: number) => void): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > MAX_TAR_CONTAINER_BYTES) {
    throw new RangeError('Invalid gzip output limit');
  }
  const source = Readable.from([input]);
  const stream = source.pipe(createGunzip());
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.from(chunk as Uint8Array);
      if (bytes.length > maxBytes - size) throw new RangeError('Gzip output limit exceeded');
      onChunk?.(bytes.length);
      size += bytes.length;
      chunks.push(bytes);
    }
    return Buffer.concat(chunks, size);
  } finally {
    source.destroy();
    stream.destroy();
  }
}
