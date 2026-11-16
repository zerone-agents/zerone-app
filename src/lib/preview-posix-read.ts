import { close, fstat, read } from 'node:fs';
import { PREVIEW_SOURCE_MAX_BYTES, validatePreviewSource } from './preview-limits';
import { computeFileVersion } from './file-version';

export class PreviewReadChangedError extends Error {}

export interface ScopedFileOpener {
  openScoped(root: string, relative: string, device: bigint, inode: bigint): number;
  openScopedWrite?(root: string, relative: string, device: bigint, inode: bigint): number;
  copyMetadata?(source: number, destination: number): void;
  openScopedDirectory?(root: string, relative: string, device: bigint, inode: bigint): number;
  openChild?(directory: number, name: string, mode: 0 | 1): number;
  replaceChild?(directory: number, staged: string, target: string, stagedFd: number, targetFd: number): void;
  removeStagedChild?(directory: number, staged: string): void;
}

/** Reads at most the preview cap plus one byte from an already scoped native fd. */
export async function readScopedPreviewFile(
  opener: ScopedFileOpener,
  root: string,
  relative: string,
  device: bigint,
  inode: bigint,
): Promise<Buffer> {
  return (await readVersionedScopedPreviewFile(opener, root, relative, device, inode)).content;
}

/** Compute the version from the same handle and bytes that were actually read. */
export async function readVersionedScopedPreviewFile(
  opener: ScopedFileOpener,
  root: string,
  relative: string,
  device: bigint,
  inode: bigint,
  options: { allowLarge?: boolean; afterStat?: () => Promise<void> } = {},
): Promise<{ content: Buffer; version: string }> {
  try {
    return await readVersionedScopedPreviewFileOnce(opener, root, relative, device, inode, options);
  } catch (error) {
    if (!(error instanceof PreviewReadChangedError)) throw error;
    // A first access can update filesystem metadata without changing content.
    // Reopen and revalidate the scoped path; do not retry other failures.
    return readVersionedScopedPreviewFileOnce(opener, root, relative, device, inode, options);
  }
}

async function readVersionedScopedPreviewFileOnce(
  opener: ScopedFileOpener,
  root: string,
  relative: string,
  device: bigint,
  inode: bigint,
  options: { allowLarge?: boolean; afterStat?: () => Promise<void> },
): Promise<{ content: Buffer; version: string }> {
  const fd = opener.openScoped(root, relative, device, inode);
  if (!Number.isInteger(fd) || fd < 0) throw new Error('Invalid scoped file descriptor');
  try {
    const identity = await new Promise<{ dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }>((resolve, reject) => {
      fstat(fd, { bigint: true }, (error, stat) => {
        if (error) reject(error); else resolve(stat);
      });
    });
    if (identity.size < BigInt(0) || identity.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid file size');
    if (options.afterStat) await options.afterStat();
    // Do not chase a file that is continuously growing while a force-edit read is in progress.
    const readLimit = options.allowLarge ? Number(identity.size) : PREVIEW_SOURCE_MAX_BYTES + 1;
    const buffer = Buffer.allocUnsafe(options.allowLarge ? 64 * 1024 : PREVIEW_SOURCE_MAX_BYTES + 1);
    const chunks: Buffer[] = [];
    let length = 0;
    while (length < readLimit) {
      const bytesRead = await new Promise<number>((resolve, reject) => {
        read(fd, buffer, options.allowLarge ? 0 : length, options.allowLarge ? Math.min(buffer.length, readLimit - length) : buffer.length - length, null, (error, count) => {
          if (error) reject(error); else resolve(count);
        });
      });
      if (bytesRead === 0) break;
      if (options.allowLarge) chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
      length += bytesRead;
    }
    if (!options.allowLarge) validatePreviewSource(length);
    const finalStat = await new Promise<{ size: bigint; mtimeNs: bigint; ctimeNs: bigint }>((resolve, reject) => {
      fstat(fd, { bigint: true }, (error, stat) => { if (error) reject(error); else resolve(stat); });
    });
    if (finalStat.size !== identity.size || finalStat.mtimeNs !== identity.mtimeNs || finalStat.ctimeNs !== identity.ctimeNs) {
      throw new PreviewReadChangedError('File changed while reading');
    }
    const content = options.allowLarge ? Buffer.concat(chunks, length) : Buffer.from(buffer.subarray(0, length));
    return { content, version: computeFileVersion(identity.dev, identity.ino, content) };
  } finally {
    await new Promise<void>((resolve, reject) => close(fd, error => { if (error) reject(error); else resolve(); }));
  }
}
