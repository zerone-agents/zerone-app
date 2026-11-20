import { createHash, randomBytes } from 'node:crypto';
import { fstatSync, readSync } from 'node:fs'; /* upload-side descriptors only */
import path from 'node:path';
import { scopedIo } from './preview-scoped-io';
import type { ScopedFileOpener } from './preview-posix-read';

type SaveResult = { status: 'saved'; version: string } | { status: 'conflict'; currentVersion: string | null };
const pending = new Map<string, Promise<void>>();
class SaveReadChangedError extends Error {}
/** Raised when a file carries named data streams that this platform cannot
 * preserve safely: the save is refused before any staging is created. */
export class PreviewStreamPreservationError extends Error {}

type SaveContent = Buffer | { fd: number; size: number };

/** Copy an upload using bounded memory; reject a truncated or modified source. */
function writeStagedContent(stage: number, content: SaveContent): void {
  const file = Buffer.isBuffer(content) ? undefined : content;
  const initial = file ? fstatSync(file.fd, { bigint: true }) : undefined;
  if (file && (!Number.isSafeInteger(file.size) || file.size < 0 || !initial?.isFile() || initial.size !== BigInt(file.size))) {
    throw new Error('Invalid staged upload');
  }
  const length = file ? file.size : (content as Buffer).length;
  const buffer = file ? Buffer.allocUnsafe(64 * 1024) : content as Buffer;
  for (let offset = 0; offset < length;) {
    const count = file ? readSync(file.fd, buffer, 0, Math.min(buffer.length, length - offset), offset) : length - offset;
    if (count <= 0) throw new Error('Staged upload changed');
    let written = 0;
    while (written < count) {
      const amount = scopedIo.writeSync(stage, buffer, file ? written : offset + written, count - written, offset + written);
      if (amount <= 0) throw new Error('Unable to write staged content');
      written += amount;
    }
    offset += count;
  }
  if (file && initial) {
    const after = fstatSync(file.fd, { bigint: true });
    if (after.size !== initial.size || after.mtimeNs !== initial.mtimeNs || after.ctimeNs !== initial.ctimeNs) throw new Error('Staged upload changed');
  }
}

function readHandle(fd: number, afterStat?: () => void): { version: string; links: bigint } {
  const stat = scopedIo.fstatSync(fd);
  if (!stat.isFile) throw new Error('Not a file');
  if (stat.size < BigInt(0) || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid file size');
  afterStat?.();
  const bytes = Buffer.allocUnsafe(64 * 1024);
  const hash = createHash('sha256').update(`${stat.dev}:${stat.ino}:`);
  let offset = 0;
  const limit = Number(stat.size);
  while (offset < limit) {
    const count = scopedIo.readSync(fd, bytes, 0, Math.min(bytes.length, limit - offset), offset);
    if (count === 0) break;
    hash.update(bytes.subarray(0, count));
    offset += count;
  }
  const after = scopedIo.fstatSync(fd);
  if (offset !== limit || after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.ctimeNs !== stat.ctimeNs) {
    throw new SaveReadChangedError('File changed while reading');
  }
  return { version: hash.digest('hex'), links: stat.nlink };
}

/**
 * Staged save relative to an opened, authorized directory. The final comparison
 * and rename are not an atomic CAS against independent external writers.
 */
export async function saveScopedVersionedFile(options: {
  native: ScopedFileOpener;
  root: string;
  relative: string;
  rootDevice: bigint;
  rootInode: bigint;
  expectedVersion: string;
  content: SaveContent;
  scopeStillValid: () => Promise<boolean>;
  afterFinalComparison?: () => Promise<void>;
  afterVersionStat?: (phase: 'initial' | 'final') => void;
}): Promise<SaveResult> {
  const { native, root, relative, rootDevice, rootInode, expectedVersion, content, scopeStillValid } = options;
  if (!/^[0-9a-f]{64}$/.test(expectedVersion)) throw new Error('Missing or invalid file version');
  if (!native.openScopedDirectory || !native.openChild || !native.copyMetadata || !native.replaceChild || !native.removeStagedChild) {
    throw new Error('Scoped file saving is unavailable');
  }
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).some(part => !part || part === '.' || part === '..')) {
    throw new Error('Invalid scoped file path');
  }
  const key = `${rootDevice}:${rootInode}:${relative}`;
  const previous = pending.get(key) ?? Promise.resolve();
  let release!: () => void;
  const lock = new Promise<void>(resolve => { release = resolve; });
  pending.set(key, lock);
  await previous;
  try {
    if (!await scopeStillValid()) throw new Error('Preview session scope is no longer valid');
    const parent = path.dirname(relative);
    const name = path.basename(relative);
    const directory = native.openScopedDirectory(root, parent === '.' ? '' : parent, rootDevice, rootInode);
    let source = -1, stage = -1;
    let staged = false;
    const temporary = `.zerone-preview-${randomBytes(16).toString('hex')}`;
    try {
      try { source = native.openChild(directory, name, 0); } catch { return { status: 'conflict', currentVersion: null }; }
      let initial: ReturnType<typeof readHandle>;
      try { initial = readHandle(source, () => options.afterVersionStat?.('initial')); }
      catch (error) { if (error instanceof SaveReadChangedError) return { status: 'conflict', currentVersion: null }; throw error; }
      if (initial.version !== expectedVersion) return { status: 'conflict', currentVersion: initial.version };
      if (initial.links !== BigInt(1)) throw new Error('Cannot safely replace a file with multiple hard links');
      /* Bind stream policy to the verified source before any staging exists:
       * Win32 cannot create a named stream bound to a file identity, so files
       * carrying named streams (or that fail enumeration) are refused instead
       * of silently losing them or touching an unverified object. */
      if (native.hasNamedStreams) {
        let streams: number;
        try { streams = native.hasNamedStreams(source); }
        catch { throw new PreviewStreamPreservationError('Unable to confirm named data streams for this file'); }
        if (streams !== 0) throw new PreviewStreamPreservationError('Named data streams cannot be preserved safely on this platform');
      }
      stage = native.openChild(directory, temporary, 1);
      staged = true;
      native.copyMetadata(source, stage);
      writeStagedContent(stage, content);
      scopedIo.fsyncSync(stage);
      if (!await scopeStillValid()) throw new Error('Preview session scope is no longer valid');
      let currentFd: number;
      try { currentFd = native.openChild(directory, name, 0); } catch { return { status: 'conflict', currentVersion: null }; }
      try {
        let current: ReturnType<typeof readHandle>;
        try { current = readHandle(currentFd, () => options.afterVersionStat?.('final')); }
        catch (error) { if (error instanceof SaveReadChangedError) return { status: 'conflict', currentVersion: null }; throw error; }
        if (current.version !== expectedVersion) return { status: 'conflict', currentVersion: current.version };
        if (current.links !== BigInt(1)) throw new Error('Cannot safely replace a file with multiple hard links');
        if (options.afterFinalComparison) await options.afterFinalComparison();
        if (!await scopeStillValid()) throw new Error('Preview session scope is no longer valid');
        /* Final named-stream re-check on the freshly opened target handle, placed after the last
         * asynchronous authorization check so nothing else awaits between this enumeration and
         * replaceChild: staging writes and fsync can be slow, and a body-only version match does
         * not cover named streams added to the original during that window. Enumerating the open
         * handle cannot touch foreign objects. The enumeration and the replacement are still two
         * separate filesystem operations — a minimal residual race remains, as NTFS offers no
         * check-then-replace atomicity for stream policy. */
        if (native.hasNamedStreams) {
          let streams: number;
          try { streams = native.hasNamedStreams(currentFd); }
          catch { throw new PreviewStreamPreservationError('Unable to confirm named data streams for this file'); }
          if (streams !== 0) throw new PreviewStreamPreservationError('Named data streams cannot be preserved safely on this platform');
        }
        try {
          native.replaceChild(directory, temporary, name, stage, currentFd);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'SCOPED_FILE_CHANGED') throw error;
          let latest = -1;
          try { latest = native.openChild(directory, name, 0); return { status: 'conflict', currentVersion: readHandle(latest).version }; }
          catch { return { status: 'conflict', currentVersion: null }; }
          finally { if (latest >= 0) scopedIo.closeSync(latest); }
        }
      } finally { scopedIo.closeSync(currentFd); }
      staged = false;
      const saved = readHandle(stage);
      return { status: 'saved', version: saved.version };
    } finally {
      if (source >= 0) scopedIo.closeSync(source);
      if (stage >= 0) scopedIo.closeSync(stage);
      try {
        if (staged) native.removeStagedChild(directory, temporary);
      } finally {
        scopedIo.closeSync(directory);
      }
    }
  } finally {
    if (pending.get(key) === lock) pending.delete(key);
    release();
  }
}
