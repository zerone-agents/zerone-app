import fs from 'fs';
import os from 'os';
import path from 'path';
import { isPathSafe, isRootPath } from '@/lib/filesystem-path';
import type { FilesystemSubscriptionParams } from '@/types';

const DIRECTORY_EXCLUDED_PREFIXES = [
  '.next/',
  'node_modules/',
  '.git/',
  'dist/',
  'dist-electron/',
  '.turbo/',
  '.worktrees/',
];

export type FilesystemSubscriptionEvent =
  | { event: 'changed' }
  | { event: 'error'; error: string };

async function resolveAndValidatePath(params: FilesystemSubscriptionParams): Promise<string> {
  const resolvedPath = path.resolve(params.path);
  const scopeRoot = params.baseDir ? path.resolve(params.baseDir) : os.homedir();

  if (params.baseDir && isRootPath(scopeRoot)) {
    throw new Error('Cannot use filesystem root as base directory');
  }
  if (!isPathSafe(scopeRoot, resolvedPath)) {
    throw new Error(params.baseDir
      ? `${params.kind === 'file' ? 'File' : 'Directory'} is outside the project scope`
      : `${params.kind === 'file' ? 'File' : 'Directory'} is outside the allowed scope`);
  }
  if (params.kind === 'directory' && isRootPath(resolvedPath)) {
    throw new Error('Cannot watch filesystem root');
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(resolvedPath);
  } catch {
    throw new Error(`${params.kind === 'file' ? 'File' : 'Directory'} not found`);
  }
  if (params.kind === 'directory' && !stat.isDirectory()) {
    throw new Error('Path is not a directory');
  }
  if (params.kind === 'file' && !stat.isFile()) {
    throw new Error('Path is not a file');
  }
  return resolvedPath;
}

export async function createFilesystemSubscription(
  params: FilesystemSubscriptionParams,
  onEvent: (event: FilesystemSubscriptionEvent) => void,
): Promise<() => void> {
  const resolvedPath = await resolveAndValidatePath(params);
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let watcher: fs.FSWatcher;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = null;
    watcher.close();
  };
  const fail = (error: unknown) => {
    onEvent({ event: 'error', error: error instanceof Error ? error.message : String(error) });
    cleanup();
  };

  if (params.kind === 'file') {
    let lastMtime = (await fs.promises.stat(resolvedPath)).mtimeMs;
    const notifyChanged = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => onEvent({ event: 'changed' }), 200);
    };
    const checkFileChange = () => {
      void fs.promises.stat(resolvedPath).then((stat) => {
        if (stat.mtimeMs > lastMtime) {
          lastMtime = stat.mtimeMs;
          notifyChanged();
        }
      }).catch(() => {
        // Atomic writes may temporarily remove the file.
      });
    };
    watcher = fs.watch(path.dirname(resolvedPath), checkFileChange);
  } else {
    const notifyChanged = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => onEvent({ event: 'changed' }), 500);
    };
    watcher = fs.watch(
      resolvedPath,
      { recursive: process.platform === 'darwin' },
      (_eventType, filename) => {
        const relativeName = filename?.toString();
        if (relativeName && DIRECTORY_EXCLUDED_PREFIXES.some((prefix) => relativeName.startsWith(prefix))) {
          return;
        }
        notifyChanged();
      },
    );
  }

  watcher.on('error', fail);
  return cleanup;
}
