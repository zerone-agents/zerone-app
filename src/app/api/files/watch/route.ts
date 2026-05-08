import { NextRequest } from 'next/server';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { isPathSafe, isRootPath } from '@/lib/files';

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const filePath = searchParams.get('path');

  if (!filePath) {
    return new Response('Missing path parameter', { status: 400 });
  }

  const resolvedPath = path.resolve(filePath);
  const homeDir = os.homedir();
  const baseDir = searchParams.get('baseDir');

  if (baseDir) {
    const resolvedBase = path.resolve(baseDir);
    if (isRootPath(resolvedBase)) {
      return new Response('Cannot use filesystem root as base directory', { status: 403 });
    }
    if (!isPathSafe(resolvedBase, resolvedPath)) {
      return new Response('File is outside the project scope', { status: 403 });
    }
  } else {
    if (!isPathSafe(homeDir, resolvedPath)) {
      return new Response('File is outside the allowed scope', { status: 403 });
    }
  }

  try {
    await fs.promises.access(resolvedPath);
  } catch {
    return new Response('File not found', { status: 404 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let debounceTimer: ReturnType<typeof setTimeout> | null = null;
      let lastMtime: number | null = null;

      const sendEvent = () => {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(() => {
          const data = `event: filechange\ndata: ${JSON.stringify({ type: 'change' })}\n\n`;
          try {
            controller.enqueue(encoder.encode(data));
          } catch {
            // Stream already closed
          }
        }, 200);
      };

      const checkFileChange = () => {
        fs.promises.stat(resolvedPath).then((stat) => {
          if (lastMtime === null) {
            lastMtime = stat.mtimeMs;
            return;
          }
          if (stat.mtimeMs > lastMtime) {
            lastMtime = stat.mtimeMs;
            sendEvent();
          }
        }).catch(() => {
          // File may be temporarily absent during atomic write
        });
      };

      const dirPath = path.dirname(resolvedPath);

      const watcher = fs.watch(dirPath, () => {
        checkFileChange();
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

      checkFileChange();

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
