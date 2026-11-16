import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { decompressPreviewGzip } from '../../lib/preview-gzip-inspection';

describe('bounded gzip decompression', () => {
  it('returns actual decompressed bytes within the limit', async () => {
    assert.equal((await decompressPreviewGzip(gzipSync('hello'), 5)).toString(), 'hello');
  });
  it('rejects highly compressible content larger than the limit', async () => {
    await assert.rejects(decompressPreviewGzip(gzipSync('x'.repeat(100_000)), 128), /limit/i);
  });
  it('counts all concatenated gzip members and rejects malformed input', async () => {
    const concatenated = Buffer.concat([gzipSync('hello'), gzipSync('world')]);
    await assert.rejects(decompressPreviewGzip(concatenated, 8), /limit/i);
    await assert.rejects(decompressPreviewGzip(Buffer.from('not gzip'), 100));
  });
  it('rejects invalid limits before decompression', async () => {
    await assert.rejects(decompressPreviewGzip(gzipSync('hello'), -1), /limit/i);
    await assert.rejects(decompressPreviewGzip(gzipSync('hello'), Number.POSITIVE_INFINITY), /limit/i);
  });
});
