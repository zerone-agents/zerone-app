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

  if (!isPathSafe(homeDir, resolvedPath)) {
    return new Response('Directory is outside the allowed scope', { status: 403 });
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

      const sendEvent = () => {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(() => {
          const data = `event: dirchange\ndata: ${JSON.stringify({ type: 'change' })}\n\n`;
          try {
            controller.enqueue(encoder.encode(data));
          } catch {
            // Stream already closed
          }
        }, 500);
      };

      // Use recursive watch on macOS/Windows; fallback to non-recursive on Linux
      const isDarwin = process.platform === 'darwin';
      const watcher = fs.watch(resolvedPath, { recursive: isDarwin }, () => {
        sendEvent();
      });

      watcher.on('error', () => {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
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
