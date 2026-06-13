import { NextRequest } from 'next/server';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { isPathSafe, isRootPath } from '@/lib/files';

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const dirPath = searchParams.get('path');

  if (!dirPath) {
    return new Response('Missing path parameter', { status: 400 });
  }

  const resolvedPath = path.resolve(dirPath);
  const homeDir = os.homedir();
  const baseDir = searchParams.get('baseDir');

  if (baseDir) {
    const resolvedBase = path.resolve(baseDir);
    if (isRootPath(resolvedBase)) {
      return new Response('Cannot use filesystem root as base directory', { status: 403 });
    }
    if (!isPathSafe(resolvedBase, resolvedPath)) {
      return new Response('Directory is outside the project scope', { status: 403 });
    }
  } else {
    if (!isPathSafe(homeDir, resolvedPath)) {
      return new Response('Directory is outside the allowed scope', { status: 403 });
    }
  }

  if (isRootPath(resolvedPath)) {
    return new Response('Cannot watch filesystem root', { status: 403 });
  }

  try {
    const stat = await fs.promises.stat(resolvedPath);
    if (!stat.isDirectory()) {
      return new Response('Path is not a directory', { status: 400 });
    }
  } catch {
    return new Response('Directory not found', { status: 404 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let debounceTimer: ReturnType<typeof setTimeout> | null = null;

      const sendEvent = (reason: string) => {
        console.log(`[watch-dir] sendEvent triggered: ${reason}, dir=${resolvedPath}`);
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(() => {
          const data = `event: dirchange\ndata: ${JSON.stringify({ type: 'change' })}\n\n`;
          try {
            controller.enqueue(encoder.encode(data));
            console.log(`[watch-dir] SSE event sent for ${resolvedPath}`);
          } catch {
            // Stream already closed
          }
        }, 500);
      };

      // Use recursive watch on macOS/Windows; fallback to non-recursive on Linux
      const isDarwin = process.platform === 'darwin';
      console.log(`[watch-dir] starting fs.watch on ${resolvedPath}, recursive=${isDarwin}`);
      const EXCLUDED_PREFIXES = ['.next/', 'node_modules/', '.git/', 'dist/', 'dist-electron/', '.turbo/', '.worktrees/'];

      const watcher = fs.watch(resolvedPath, { recursive: isDarwin }, (eventType, filename) => {
        if (filename && EXCLUDED_PREFIXES.some(p => filename.startsWith(p))) {
          return;
        }
        console.log(`[watch-dir] fs.watch event: type=${eventType}, file=${filename}, dir=${resolvedPath}`);
        sendEvent(`fs.watch ${eventType} on ${filename}`);
      });

      watcher.on('error', () => {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        watcher.close();
        try {
          controller.close();
        } catch {
          // Already closed
        }
      });

      request.signal.addEventListener('abort', () => {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        watcher.close();
        try {
          controller.close();
        } catch {
          // Already closed
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}
