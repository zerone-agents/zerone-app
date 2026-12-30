import { closeSync, fsyncSync, openSync } from 'node:fs';
import { open } from 'node:fs/promises';

export interface DirectorySyncHandle {
  sync(): Promise<void>;
  close(): Promise<void>;
}

export interface DirectorySyncFs {
  openSync?(path: string, flags: string): number;
  closeSync?(fd: number): void;
  fsyncSync?(fd: number): void;
  open?(path: string, flags: string): Promise<DirectorySyncHandle>;
}

export interface DirectorySyncOptions {
  platform?: NodeJS.Platform;
  fs?: DirectorySyncFs;
}

/**
 * Windows can open directory handles, but FlushFileBuffers on a handle opened
 * with 'r' fails with EPERM. File payloads are still fsynced directly before
 * their containing directories; POSIX keeps directory-entry durability checks.
 */
export function shouldSyncDirectory(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32';
}

export function syncDirectorySync(path: string, options: DirectorySyncOptions = {}): void {
  if (!shouldSyncDirectory(options.platform)) return;
  const openDirectory = options.fs?.openSync ?? openSync;
  const syncHandle = options.fs?.fsyncSync ?? fsyncSync;
  const closeHandle = options.fs?.closeSync ?? closeSync;
  const fd = openDirectory(path, 'r');
  try {
    syncHandle(fd);
  } finally {
    closeHandle(fd);
  }
}

export async function syncDirectory(path: string, options: DirectorySyncOptions = {}): Promise<void> {
  if (!shouldSyncDirectory(options.platform)) return;
  const openDirectory = options.fs?.open ?? open;
  const handle = await openDirectory(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
