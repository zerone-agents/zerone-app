import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { gzipSync } from 'node:zlib';
import { inspectPreviewTar } from '../../lib/preview-tar-inspection';
import { inspectPreviewZip } from '../../lib/preview-zip-inspection';
import { PreviewArchiveBudget } from '../../lib/preview-archive-budget';
import { inspectNestedArchive } from '../../lib/preview-nested-archive';

const limits = { maxEntries: 3, maxEntryBytes: 6, maxTotalBytes: 8, maxDepth: 2 };
function tarEntry(name: string, content: string | Buffer, type = '0'): Buffer {
  const data = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return Buffer.concat([header, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}
const archive = (...entries: Buffer[]) => Buffer.concat([...entries, Buffer.alloc(1024)]);

describe('preview TAR inspection', () => {
  it('accepts bounded regular files and counts actual data', async () => {
    await inspectPreviewTar(archive(tarEntry('a.txt', '12345')), limits);
    await assert.rejects(inspectPreviewTar(archive(tarEntry('a.txt', '1234567')), limits), /size/i);
    await assert.rejects(inspectPreviewTar(archive(tarEntry('a.txt', '12345'), tarEntry('b.txt', '1234')), limits), /total/i);
  });
  it('rejects traversal, links and malformed checksums', async () => {
    await assert.rejects(inspectPreviewTar(archive(tarEntry('../outside', 'x')), limits), /path/i);
    await assert.rejects(inspectPreviewTar(archive(tarEntry('link', '', '2')), limits), /type|link/i);
    const malformed = archive(tarEntry('a', 'x'));
    malformed[0] ^= 1;
    await assert.rejects(inspectPreviewTar(malformed, limits), /checksum/i);
  });
  it('rejects too many entries and truncated content', async () => {
    await assert.rejects(inspectPreviewTar(archive(...Array.from({ length: 4 }, (_, index) => tarEntry(`${index}`, ''))), limits), /entries/i);
    await assert.rejects(inspectPreviewTar(tarEntry('a', 'x').subarray(0, 513), limits), /truncated|terminator/i);
  });
  it('applies the same depth and entry budget to a ZIP inside TAR', async () => {
    const zip = new JSZip();
    zip.file('inner.txt', 'x');
    const nested = await zip.generateAsync({ type: 'nodebuffer' });
    const nestedLimits = { maxEntries: 1, maxEntryBytes: 2048, maxTotalBytes: 4096, maxDepth: 2 };
    await assert.rejects(inspectPreviewTar(archive(tarEntry('inner.zip', nested)), nestedLimits), /entries/i);
    await assert.rejects(inspectPreviewTar(archive(tarEntry('inner.zip', nested)), { ...nestedLimits, maxEntries: 4, maxDepth: 0 }), /depth/i);
  });
  it('checks mixed ZIP, TAR and gzip nesting against one budget', async () => {
    const innerTar = archive(tarEntry('inside.txt', '12345'));
    const compressed = gzipSync(innerTar);
    const zip = new JSZip();
    zip.file('nested.tgz', compressed);
    const container = await zip.generateAsync({ type: 'nodebuffer' });
    const mixedLimits = { maxEntries: 5, maxEntryBytes: 8192, maxTotalBytes: 16384, maxDepth: 1 };
    await inspectPreviewZip(container, mixedLimits);
    await assert.rejects(inspectPreviewZip(container, { ...mixedLimits, maxDepth: 0 }), /depth/i);
    await assert.rejects(inspectPreviewZip(container, { ...mixedLimits, maxEntries: 1 }), /entries/i);
  });
  it('allows a tar.gz with multiple small files up to the total budget', async () => {
    const tar = archive(tarEntry('a', '12345'), tarEntry('b', '12345'), tarEntry('c', '12345'));
    const totalLimits = { maxEntries: 3, maxEntryBytes: 5, maxTotalBytes: 15, maxDepth: 2 };
    await inspectNestedArchive(gzipSync(tar), new PreviewArchiveBudget(totalLimits), 0, 'files.tar.gz');
    await assert.rejects(inspectNestedArchive(gzipSync(tar), new PreviewArchiveBudget({ ...totalLimits, maxTotalBytes: 14 }), 0, 'files.tgz'), /total/i);
  });
});
