import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs/promises';
import path from 'path';
import simpleGit from 'simple-git';
import { isPathSafe } from '@/lib/files';
import { parseUnifiedDiff } from '@/lib/diff-parser';
import { buildUntrackedDiff, RENAME_PATCH_UNAVAILABLE } from '@/lib/git-diff';
import { GitRenamePatchError, readFilePatch, trackedFileDiff } from '@/lib/git-diff-context';
import { getCommitFileDiff } from '@/lib/git-commit';
import { getDirectoryGitStatus } from '@/lib/git-directory-status';
import type { GitFileDiffResponse, ErrorResponse } from '@/types';

const MAX_UNTRACKED_BYTES = 512 * 1024;
const BINARY_SCAN_BYTES = 8192;

function renamePatchError(error: GitRenamePatchError) {
  return NextResponse.json<ErrorResponse>(
    { code: RENAME_PATCH_UNAVAILABLE, error: error.message },
    { status: 500 },
  );
}

function resolveStatus(f: { index: string; working_dir: string }): string {
  if (f.index === '?' && f.working_dir === '?') return '?';
  return f.working_dir !== ' ' && f.working_dir !== '?' ? f.working_dir : f.index;
}

function isBinaryBuffer(buffer: Buffer): boolean {
  const scanWindow = buffer.subarray(0, Math.min(buffer.length, BINARY_SCAN_BYTES));
  return scanWindow.includes(0);
}

function decodeUtf8(buffer: Buffer): string {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return decoder.decode(buffer);
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const dir = searchParams.get('dir');
  const filePath = searchParams.get('path');
  const commit = searchParams.get('commit');

  if (!dir || !filePath) {
    return NextResponse.json<ErrorResponse>({ error: 'Missing dir or path parameter' }, { status: 400 });
  }

  const resolvedDir = path.resolve(dir);
  const absolutePath = path.resolve(resolvedDir, filePath);
  if (!isPathSafe(resolvedDir, absolutePath)) {
    return NextResponse.json<ErrorResponse>({ error: 'Path outside repository' }, { status: 400 });
  }

  const git = simpleGit({ baseDir: resolvedDir });
  let isRepo = false;
  try {
    isRepo = await git.checkIsRepo();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json<ErrorResponse>({ error: `Failed to verify git repository: ${message}` }, { status: 500 });
  }
  if (!isRepo) {
    return NextResponse.json<ErrorResponse>({ error: 'Not a git repository' }, { status: 400 });
  }

  if (commit) {
    try {
      return NextResponse.json<GitFileDiffResponse>(
        await getCommitFileDiff(resolvedDir, commit, filePath)
      );
    } catch (error) {
      if (error instanceof GitRenamePatchError) return renamePatchError(error);
      const message = error instanceof Error ? error.message : String(error);
      const status = message === 'Invalid commit' || message === 'Path outside repository' || message === 'File is not part of commit' ? 400 : 500;
      return NextResponse.json<ErrorResponse>({ error: message }, { status });
    }
  }

  let statusChar = '';
  let oldPath: string | undefined;
  let stagedRename = false;
  try {
    const { files } = await getDirectoryGitStatus(git);
    const file = files.find((f) => f.path === filePath);
    if (file) {
      statusChar = resolveStatus(file);
      oldPath = file.from;
      stagedRename = file.index === 'R';
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json<ErrorResponse>({ error: `Failed to get git status: ${message}` }, { status: 500 });
  }

  let diffText = '';
  let binary = false;
  let truncated = false;

  if (statusChar === '?') {
    let handle: fs.FileHandle | undefined;
    try {
      handle = await fs.open(absolutePath, 'r');
      const stat = await handle.stat();
      const bytesToRead = Math.min(stat.size, MAX_UNTRACKED_BYTES);
      const buffer = Buffer.alloc(bytesToRead);
      const { bytesRead } = await handle.read(buffer, 0, bytesToRead, 0);
      const contentBuffer = bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead);
      truncated = stat.size > MAX_UNTRACKED_BYTES;

      if (isBinaryBuffer(contentBuffer)) {
        binary = true;
        diffText = '';
      } else {
        try {
          const content = decodeUtf8(contentBuffer);
          diffText = buildUntrackedDiff(filePath, content);
        } catch {
          binary = true;
          diffText = '';
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = (error as NodeJS.ErrnoException)?.code;
      if (typeof code === 'string') {
        return NextResponse.json<ErrorResponse>({ error: `Failed to read file: ${message}` }, { status: 500 });
      }
      return NextResponse.json<ErrorResponse>({ error: `Failed to process file: ${message}` }, { status: 500 });
    } finally {
      try {
        await handle?.close();
      } catch {
        // ignore close errors
      }
    }
  } else {
    let unstagedDiff = '';
    let stagedDiff = '';
    let unstagedError: string | undefined;
    let stagedError: string | undefined;

    // A staged rename can have further edits at its destination in the worktree.
    const args = ['--no-replace-objects', 'diff', '--relative', '--find-renames'];
    try {
      unstagedDiff = await readFilePatch(opts => git.raw([...args, ...opts]), filePath, stagedRename ? undefined : oldPath);
    } catch (error) {
      if (error instanceof GitRenamePatchError) return renamePatchError(error);
      unstagedError = error instanceof Error ? error.message : String(error);
    }
    try {
      stagedDiff = await readFilePatch(opts => git.raw([...args, '--cached', ...opts]), filePath, stagedRename ? oldPath : undefined);
    } catch (error) {
      if (error instanceof GitRenamePatchError) return renamePatchError(error);
      stagedError = error instanceof Error ? error.message : String(error);
    }

    if ((unstagedError && stagedError) || (oldPath && (stagedRename ? stagedError : unstagedError))) {
      return NextResponse.json<ErrorResponse>(
        { error: `Failed to get diff: ${[unstagedError, stagedError].filter(Boolean).join('; ')}` },
        { status: 500 }
      );
    }

    return NextResponse.json<GitFileDiffResponse>({
      path: filePath,
      oldPath,
      status: statusChar,
      ...await trackedFileDiff(resolvedDir, filePath, [unstagedDiff, stagedDiff], oldPath),
    });
  }

  let additions = 0;
  let deletions = 0;
  if (!binary && diffText) {
    const parsed = parseUnifiedDiff(diffText);
    additions = parsed.additions;
    deletions = parsed.deletions;
  }

  const response: GitFileDiffResponse = {
    path: filePath,
    oldPath,
    status: statusChar,
    diff: diffText,
    additions,
    deletions,
    binary,
    truncated,
  };

  return NextResponse.json<GitFileDiffResponse>(response);
}
