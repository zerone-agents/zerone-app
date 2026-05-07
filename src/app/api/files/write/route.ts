import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import os from 'os';
import { writeFileContent, isPathSafe, isRootPath } from '@/lib/files';
import type { FileWriteResponse, ErrorResponse } from '@/types';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { path: filePath, content, baseDir } = body;

    if (!filePath || typeof content !== 'string') {
      return NextResponse.json<ErrorResponse>(
        { error: 'Missing path or content parameter' },
        { status: 400 }
      );
    }

    const resolvedPath = path.resolve(filePath);
    const homeDir = os.homedir();

    if (baseDir) {
      const resolvedBase = path.resolve(baseDir);
      if (isRootPath(resolvedBase)) {
        return NextResponse.json<ErrorResponse>(
          { error: 'Cannot use filesystem root as base directory' },
          { status: 403 }
        );
      }
      if (!isPathSafe(resolvedBase, resolvedPath)) {
        return NextResponse.json<ErrorResponse>(
          { error: 'File is outside the project scope' },
          { status: 403 }
        );
      }
    } else {
      if (!isPathSafe(homeDir, resolvedPath)) {
        return NextResponse.json<ErrorResponse>(
          { error: 'File is outside the allowed scope' },
          { status: 403 }
        );
      }
    }

    await writeFileContent(resolvedPath, content);
    return NextResponse.json<FileWriteResponse>({ success: true });
  } catch (error) {
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to write file' },
      { status: 500 }
    );
  }
}
