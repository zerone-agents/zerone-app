import { NextRequest, NextResponse } from 'next/server';
import { execFile, type ExecFileException } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'fs';
import path from 'path';
import simpleGit, { type SimpleGit } from 'simple-git';
import { getDirectoryGitStatus } from '@/lib/git-directory-status';
import type { GitStatusResponse, GitChangedFile, ErrorResponse, GitCommit } from '@/types';

const MAX_LINE_COUNT_BYTES = 1024 * 1024;
const run = promisify(execFile);

// Git can report "not a git repository" even with a readable HEAD if it cannot
// traverse objects or refs. A .git directory or worktree file contradicts that
// diagnosis, so only confirm it when every ancestor is known to lack a marker.
async function resolveNegativeProbe(dir: string): Promise<false | undefined> {
  let current: string;
  try {
    current = await fs.promises.realpath(dir);
  } catch {
    return undefined;
  }
  for (;;) {
    try {
      await fs.promises.lstat(path.join(current, '.git'));
      return undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
    }
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

async function probeWorktree(dir: string): Promise<boolean | undefined> {
  try {
    // A deleted workspace and a missing Git executable can both produce ENOENT.
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false;
    const { stdout } = await run('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: dir, env: { ...process.env, LC_ALL: 'C' }, timeout: 3000,
    });
    if (stdout.trim() === 'true') return true;
    if (stdout.trim() === 'false') return false;
  } catch (error) {
    // Exit 128 alone can also mean an ownership or configuration error.
    const { code, stderr } = error as ExecFileException;
    if (code === 128 && stderr?.startsWith('fatal: not a git repository (')) {
      return resolveNegativeProbe(dir);
    }
  }
  return undefined;
}

function gitUnavailable() {
  return NextResponse.json<ErrorResponse>({ error: 'Git status unavailable' }, { status: 503 });
}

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
  const isRepo = await probeWorktree(resolvedDir);
  if (isRepo === undefined) return gitUnavailable();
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

  if (!isRepo) return NextResponse.json<GitStatusResponse>(result);

  let git: SimpleGit;
  try {
    git = simpleGit({ baseDir: resolvedDir, config: ['core.quotePath=false'] });
  } catch {
    return gitUnavailable();
  }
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
    return gitUnavailable();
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
