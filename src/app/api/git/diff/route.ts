import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs/promises';
import path from 'path';
import simpleGit from 'simple-git';
import { isPathSafe } from '@/lib/files';
import { parseUnifiedDiff } from '@/lib/diff-parser';
import { buildUntrackedDiff } from '@/lib/git-diff';
import type { GitFileDiffResponse, ErrorResponse } from '@/types';

const MAX_DIFF_BYTES = 1024 * 1024;
const MAX_UNTRACKED_BYTES = 512 * 1024;

function resolveStatus(f: { index: string; working_dir: string }): string {
  if (f.index === '?' && f.working_dir === '?') return '?';
  return f.working_dir !== ' ' && f.working_dir !== '?' ? f.working_dir : f.index;
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const dir = searchParams.get('dir');
  const filePath = searchParams.get('path');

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
  try { isRepo = await git.checkIsRepo(); } catch { /* ignore */ }
  if (!isRepo) {
    return NextResponse.json<ErrorResponse>({ error: 'Not a git repository' }, { status: 400 });
  }

  let statusChar = '';
  let oldPath: string | undefined;
  try {
    const status = await git.status();
    const file = status.files.find((f) => f.path === filePath);
    if (file) {
      statusChar = resolveStatus(file);
      oldPath = (file as { from?: string }).from;
    }
  } catch {
    // ignore
  }

  let diffText = '';
  let binary = false;
  let truncated = false;

  try {
    if (statusChar === '?') {
      const stat = await fs.stat(absolutePath);
      const needsTruncation = stat.size > MAX_UNTRACKED_BYTES;
      const content = await fs.readFile(
        absolutePath,
        { encoding: 'utf-8', flag: 'r' }
      );
      diffText = buildUntrackedDiff(
        filePath,
        needsTruncation ? content.slice(0, MAX_UNTRACKED_BYTES) : content
      );
      truncated = needsTruncation;
    } else {
      const parts: string[] = [];
      try { parts.push(await git.diff(['--', filePath])); } catch {}
      try { parts.push(await git.diff(['--cached', '--', filePath])); } catch {}
      diffText = parts.filter(Boolean).join('\n');
      if (diffText.length > MAX_DIFF_BYTES) {
        diffText = diffText.slice(0, MAX_DIFF_BYTES);
        truncated = true;
      }
      binary = diffText.includes('Binary files');
    }
  } catch {
    // ignore, return empty diff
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
