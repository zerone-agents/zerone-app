import { type PreviewArchiveBudget } from './preview-archive-budget';
import { decompressPreviewGzip } from './preview-gzip-inspection';
import { inspectPreviewTarWithBudget } from './preview-tar-inspection';
import { inspectPreviewZipWithBudget } from './preview-zip-inspection';

/** Inspect supported nested formats with one budget; reject unsupported compressed formats. */
export async function inspectNestedArchive(data: Buffer, budget: PreviewArchiveBudget, depth: number, name = ''): Promise<void> {
  const lowerName = name.toLowerCase();
  const zipName = /\.(zip|docx|docm|dotx|dotm|xlsx|xlsm|xlsb|xltx|xltm|pptx|pptm|ppsx|ppsm|potx|potm|odt|ods|odp|epub|xps|ofd|xmind)$/.test(lowerName);
  const gzipName = /\.(gz|tgz)$/.test(lowerName);
  const tarName = /\.tar$/.test(lowerName);
  const unsupportedName = /\.(rar|7z|bz2|xz)$/.test(lowerName);
  const zipSignature = data.length >= 4 && (data.readUInt32LE(0) === 0x04034b50 || data.readUInt32LE(0) === 0x06054b50);
  const gzipSignature = data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b;
  const tarSignature = data.length >= 263 && data.subarray(257, 262).toString('ascii') === 'ustar';
  if (unsupportedName) throw new Error('Unsupported nested archive format');
  if ((zipName && !zipSignature) || (gzipName && !gzipSignature) || (tarName && !tarSignature && !data.every(byte => byte === 0))) {
    throw new Error('Nested archive signature does not match its filename');
  }
  if (zipSignature) {
    await inspectPreviewZipWithBudget(data, budget, depth);
  } else if (gzipSignature) {
    if (lowerName.endsWith('.tgz') || lowerName.endsWith('.tar.gz')) {
      budget.checkDepth(depth);
      const expanded = await decompressPreviewGzip(data, budget.maxTarContainerBytes);
      await inspectPreviewTarWithBudget(expanded, budget, depth);
      return;
    }
    const entry = budget.startEntry(depth);
    const expanded = await decompressPreviewGzip(data, budget.maxEntryBytes, entry.addBytes);
    if (expanded.length >= 263 && expanded.subarray(257, 262).toString('ascii') === 'ustar') {
      await inspectPreviewTarWithBudget(expanded, budget, depth);
    } else {
      await inspectNestedArchive(expanded, budget, depth + 1, lowerName.replace(/\.gz$/, ''));
    }
  } else if (tarSignature || tarName) {
    await inspectPreviewTarWithBudget(data, budget, depth);
  } else if ((data[0] === 0x42 && data[1] === 0x5a && data[2] === 0x68) ||
    (data.length >= 6 && data.subarray(0, 6).equals(Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]))) ||
    (data.length >= 6 && data.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) ||
    (data.length >= 7 && data.subarray(0, 6).equals(Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])))) {
    throw new Error('Unsupported nested archive format');
  }
}
