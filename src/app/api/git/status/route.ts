import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import simpleGit, { type SimpleGit } from 'simple-git';
import { getDirectoryGitStatus } from '@/lib/git-directory-status';
import type { GitStatusResponse, GitChangedFile, ErrorResponse, GitCommit } from '@/types';

const MAX_LINE_COUNT_BYTES = 1024 * 1024;

function countFileLines(absPath: string): number {
  try {
    const stat = fs.statSync(absPath);
    if (stat.size > MAX_LINE_COUNT_BYTES) return 0;
    const content = fs.readFileSync(absPath, 'utf-8');
    if (content.length === 0) return 0;
    let n = content.split('\n').length;
    if (content.endsWith('\n')) n -= 1;
    return n;
  } catch {
    return 0;
  }
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const dir = searchParams.get('dir');

  if (!dir) {
    return NextResponse.json<ErrorResponse>(
      { error: 'Missing dir parameter' },
      { status: 400 }
    );
  }

  const resolvedDir = path.resolve(dir);
  let git: SimpleGit | undefined;
  let isRepo = false;
  try {
    git = simpleGit({ baseDir: resolvedDir, config: ['core.quotePath=false'] });
    isRepo = await git.checkIsRepo();
  } catch {
    // A session's directory may have been moved or deleted.
  }
  if (searchParams.get('probe') === '1') return NextResponse.json({ isRepo });

  const result: GitStatusResponse = {
    isRepo,
    branch: null,
    localBranches: [],
    detached: false,
    dirty: false,
    changedFiles: [],
    ahead: 0,
    behind: 0,
    hasUpstream: false,
    recentCommits: [],
  };

  if (!git || !isRepo) return NextResponse.json<GitStatusResponse>(result);

  try {
    const branches = await git.branchLocal();
    result.localBranches = Object.keys(branches.branches);
  } catch {
    // ignore
  }

  let upstreamRef: string | null = null;
  const recent = ['--max-count=3'];

  try {
    const { status, files, prefix } = await getDirectoryGitStatus(git);
    if (prefix) recent.push('--', '.');
    result.branch = status.detached ? null : (status.current || null);
    result.detached = status.detached;
    result.ahead = status.ahead;
    result.behind = status.behind;
    result.hasUpstream = !!status.tracking;
    upstreamRef = status.tracking || null;

    const diffMap = new Map<string, { additions: number; deletions: number }>();
    function mergeDiff(files: Array<{ file: string; insertions?: number; deletions?: number; binary?: boolean }>) {
      for (const f of files) {
        if (f.binary || f.insertions === undefined || f.deletions === undefined) continue;
        const prev = diffMap.get(f.file) ?? { additions: 0, deletions: 0 };
        diffMap.set(f.file, {
          additions: prev.additions + f.insertions,
          deletions: prev.deletions + f.deletions,
        });
      }
    }
    try { mergeDiff((await git.diffSummary(['--relative'])).files); } catch { /* ignore */ }
    try { mergeDiff((await git.diffSummary(['--cached', '--relative'])).files); } catch { /* ignore */ }

    result.changedFiles = files.map((f) => {
      const file: GitChangedFile = {
        path: f.path,
        status: f.index === '?' && f.working_dir === '?' ? '?' : (f.working_dir !== ' ' && f.working_dir !== '?' ? f.working_dir : f.index),
      };
      const isUntracked = f.index === '?' && f.working_dir === '?';
      if (isUntracked) {
        file.additions = countFileLines(path.join(resolvedDir, f.path));
        file.deletions = 0;
      } else {
        const ns = diffMap.get(f.path);
        if (ns) {
          file.additions = ns.additions;
          file.deletions = ns.deletions;
        }
      }
      return file;
    });
    result.dirty = result.changedFiles.length > 0;
  } catch {
    // ignore
  }

  try {
    let log = await git.log(upstreamRef ? [`${upstreamRef}..HEAD`, ...recent] : recent);
    if (upstreamRef && (log.all?.length ?? 0) === 0) {
      log = await git.log(recent);
    }
    result.recentCommits = (log.all ?? []).slice(0, 3).map((c) => ({
      hash: (c.hash ?? '').slice(0, 7),
      subject: c.message ?? '',
    } as GitCommit));
  } catch {
    // ignore
  }

  return NextResponse.json<GitStatusResponse>(result);
}
