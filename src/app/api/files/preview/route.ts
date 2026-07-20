import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import os from 'os';
import { readFilePreview, isPathSafe, isRootPath, isImageFile, readImageFile, isPdfFile, readPdfFile, isDocxFile, readDocxFile, isTextFile, getUnsupportedPreview, isHtmlFile, readHtmlPreview, FileTooLargeError } from '@/lib/files';
import type { FilePreviewResponse, ErrorResponse } from '@/types';

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const filePath = searchParams.get('path');
  // 0 = no truncation; negative values clamped to 0 inside readFilePreview.
  // Previous cap of 1000 lines removed — users want to see the whole file.
  const maxLines = Math.max(0, parseInt(searchParams.get('maxLines') || '0', 10));

  if (!filePath) {
    return NextResponse.json<ErrorResponse>(
      { error: 'Missing path parameter' },
      { status: 400 }
    );
  }

  const resolvedPath = path.resolve(filePath);
  const homeDir = os.homedir();

  // Validate that the file is within the session's working directory.
  // baseDir may be on a different drive than homeDir on Windows.
  // Only reject root paths as baseDir to prevent full-disk access.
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
    // Fallback: without a baseDir, restrict to the user's home directory
    // to prevent reading arbitrary system files like /etc/passwd
    if (!isPathSafe(homeDir, resolvedPath)) {
      return NextResponse.json<ErrorResponse>(
        { error: 'File is outside the allowed scope' },
        { status: 403 }
      );
    }
  }

  try {
    // Handle image files separately
    if (isImageFile(resolvedPath)) {
      const { mimeType, data } = await readImageFile(resolvedPath);
      return NextResponse.json<FilePreviewResponse>({
        preview: {
          path: resolvedPath,
          type: 'image',
          mimeType,
          data,
        },
      });
    }

    // Handle PDF files
    if (isPdfFile(resolvedPath)) {
      const { mimeType, data } = await readPdfFile(resolvedPath);
      return NextResponse.json<FilePreviewResponse>({
        preview: {
          path: resolvedPath,
          type: 'pdf',
          mimeType,
          data,
        },
      });
    }

    // Handle DOCX files
    if (isDocxFile(resolvedPath)) {
      const { content } = await readDocxFile(resolvedPath);
      return NextResponse.json<FilePreviewResponse>({
        preview: {
          path: resolvedPath,
          type: 'docx',
          content,
        },
      });
    }

    // Handle supported text files
    if (isTextFile(resolvedPath)) {
      if (isHtmlFile(resolvedPath)) {
        const preview = await readHtmlPreview(resolvedPath, baseDir || undefined);
        return NextResponse.json<FilePreviewResponse>({ preview });
      }
      const preview = await readFilePreview(resolvedPath, maxLines);
      return NextResponse.json<FilePreviewResponse>({ preview });
    }

    return NextResponse.json<FilePreviewResponse>({
      preview: getUnsupportedPreview(resolvedPath),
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
