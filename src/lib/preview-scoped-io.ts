import { closeSync, fstat, fstatSync, fsyncSync, read, readSync, writeSync } from 'node:fs';
import { loadPreviewNativeBinding } from './preview-native-loader';
import type { ScopedFileOpener } from './preview-posix-read';

/**
 * Platform seam for every I/O performed on descriptors produced by the scoped
 * native module. POSIX descriptors are real kernel fds, so node:fs works on
 * them unchanged. Windows descriptors are internal tokens (libuv >= 1.49 keeps
 * its own fd table and rejects CRT fds), so all verbs go back into the module.
 */
export interface ScopedStat {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  nlink: bigint;
  isFile: boolean;
  isDirectory: boolean;
}

export interface ScopedIo {
  fstat(fd: number): Promise<ScopedStat>;
  fstatSync(fd: number): ScopedStat;
  readAt(fd: number, buffer: Buffer, bufferOffset: number, length: number, position: number | null): Promise<number>;
  readSync(fd: number, buffer: Buffer, bufferOffset: number, length: number, position: number | null): number;
  writeSync(fd: number, buffer: Buffer, bufferOffset: number, length: number, position: number | null): number;
  fsyncSync(fd: number): void;
  closeSync(fd: number): void;
}

interface NativeIo extends ScopedFileOpener {
  statScoped(fd: number): ScopedStat;
  readScoped(fd: number, buffer: Buffer, bufferOffset: number, length: number, position: number): number;
  writeScoped(fd: number, buffer: Buffer, bufferOffset: number, length: number, position: number): number;
  fsyncScoped(fd: number): void;
  closeScoped(fd: number): void;
}

function toScoped(stat: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint; nlink: bigint; isFile(): boolean; isDirectory(): boolean }): ScopedStat {
  return {
    dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs, nlink: stat.nlink,
    isFile: stat.isFile(), isDirectory: stat.isDirectory(),
  };
}

const posixIo: ScopedIo = {
  /* node:fs/promises has no fstat/read; wrap the callback forms. */
  fstat: fd => new Promise((resolve, reject) => {
    fstat(fd, { bigint: true }, (error, stat) => { if (error) reject(error); else resolve(toScoped(stat)); });
  }),
  fstatSync: fd => toScoped(fstatSync(fd, { bigint: true })),
  readAt: (fd, buffer, bufferOffset, length, position) => new Promise((resolve, reject) => {
    read(fd, buffer, bufferOffset, length, position, (error, bytesRead) => { if (error) reject(error); else resolve(bytesRead); });
  }),
  readSync: (fd, buffer, bufferOffset, length, position) => readSync(fd, buffer, bufferOffset, length, position ?? null),
  writeSync: (fd, buffer, bufferOffset, length, position) => writeSync(fd, buffer, bufferOffset, length, position ?? null),
  fsyncSync: fd => { fsyncSync(fd); },
  closeSync: fd => { closeSync(fd); },
};

let native: NativeIo | undefined;
function nativeIo(): NativeIo {
  native ??= loadPreviewNativeBinding() as NativeIo;
  return native;
}

const win32Io: ScopedIo = {
  fstat: async fd => nativeIo().statScoped(fd),
  fstatSync: fd => nativeIo().statScoped(fd),
  readAt: async (fd, buffer, bufferOffset, length, position) =>
    nativeIo().readScoped(fd, buffer, bufferOffset, length, position ?? -1),
  readSync: (fd, buffer, bufferOffset, length, position) =>
    nativeIo().readScoped(fd, buffer, bufferOffset, length, position ?? -1),
  writeSync: (fd, buffer, bufferOffset, length, position) =>
    nativeIo().writeScoped(fd, buffer, bufferOffset, length, position ?? -1),
  fsyncSync: fd => { nativeIo().fsyncScoped(fd); },
  closeSync: fd => { nativeIo().closeScoped(fd); },
};

export const scopedIo: ScopedIo = process.platform === 'win32' ? win32Io : posixIo;
