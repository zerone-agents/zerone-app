import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import os from 'os';
import { readFilePreview, isPathSafe, isRootPath, FileTooLargeError, FILE_PREVIEW_MAX_BYTES } from '@/lib/files';
import type { FileContentResponse, ErrorResponse } from '@/types';

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const filePath = searchParams.get('path');
  // Client sets ?force=true after confirming the size-warning dialog.
  // Removes the byte cap so the user can still edit very large files if
  // they really want to.
  const force = searchParams.get('force') === 'true';
  const maxSizeBytes = force ? 0 : FILE_PREVIEW_MAX_BYTES;

  if (!filePath) {
    return NextResponse.json<ErrorResponse>(
      { error: 'Missing path parameter' },
      { status: 400 }
    );
  }

  const resolvedPath = path.resolve(filePath);
  const homeDir = os.homedir();

  const baseDir = searchParams.get('baseDir');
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

  try {
    const preview = await readFilePreview(resolvedPath, 0, maxSizeBytes); // 0 = no line limit
    return NextResponse.json<FileContentResponse>({
      content: preview.content || '',
      language: preview.language,
    });
  } catch (error) {
    if (error instanceof FileTooLargeError) {
      return NextResponse.json<ErrorResponse>(
        { error: error.message, code: 'FILE_TOO_LARGE' },
        { status: 413 },
      );
    }
    return NextResponse.json<ErrorResponse>(
      { error: error instanceof Error ? error.message : 'Failed to read file' },
      { status: 500 }
    );
  }
}
