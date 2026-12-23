import { NextRequest, NextResponse } from 'next/server';
import { execFile, type ExecFileException } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'fs';
import path from 'path';
import simpleGit, { type SimpleGit } from 'simple-git';
import { getDirectoryGitStatus } from '@/lib/git-directory-status';
import { parseGitNumstat } from '@/lib/git-diff';
import type { GitStatusResponse, GitChangedFile, ErrorResponse } from '@/types';

const INITIAL_COMMITS = 30;
const MORE_COMMITS = 20;
const MAX_LINE_COUNT_BYTES = 1024 * 1024;
const run = promisify(execFile);

// Fetch can replace or remove the shallow boundary without moving either ref.
// Let Git resolve the shared metadata path for linked worktrees.
async function shallowRevision(git: SimpleGit, dir: string) {
  const file = await git.revparse(['--git-path', 'shallow']);
  try {
    const stat = await fs.promises.stat(path.resolve(dir, file.trimEnd()), { bigint: true });
    return `${stat.ino}:${stat.mtimeNs}:${stat.size}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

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

  const offset = Number(searchParams.get('offset') ?? 0);
  if (!Number.isSafeInteger(offset) || (offset !== 0 &&
    (offset < INITIAL_COMMITS || (offset - INITIAL_COMMITS) % MORE_COMMITS !== 0))) {
    return NextResponse.json({ error: 'Invalid offset' }, { status: 400 });
  }
  const pageSize = offset === 0 ? INITIAL_COMMITS : MORE_COMMITS;

  try {
    const { status, files, prefix } = await getDirectoryGitStatus(git);
    result.branch = status.detached ? null : (status.current || null);
    result.detached = status.detached;
    result.ahead = status.ahead;
    result.behind = status.behind;
    result.hasUpstream = !!status.tracking;
    const [upstream, shallow] = await Promise.all([
      status.tracking ? git.revparse(['--verify', '@{upstream}']).then(s => s.trim(), () => '') : '',
      shallowRevision(git, resolvedDir),
    ]);
    result.historyKey = JSON.stringify([status.current, status.oid, upstream, shallow]);
    if (offset && searchParams.get('historyKey') !== result.historyKey) {
      return NextResponse.json({ error: 'History changed' }, { status: 409 });
    }
    if (status.oid && status.oid !== '(initial)') {
      const scope = prefix ? ['--', '.'] : [];
      const [log, local] = await Promise.all([
        git.raw(['log', '--no-color', '--no-show-signature', '--decorate=full', '--decorate-refs=refs/tags/',
          '--format=%H%x00%an%x00%cI%x00%D%x00%s', `--skip=${offset}`, `--max-count=${pageSize + 1}`, status.oid, ...scope])
          .catch(() => null),
        upstream && status.ahead
          ? git.raw(['rev-list', `--max-count=${offset + pageSize}`, `${upstream}..${status.oid}`, ...scope]).catch(() => '')
          : '',
      ]);
      // History failures should not hide the working tree; an older page can be retried.
      if (log === null && offset) return gitUnavailable();
      const entries = log ? log.trimEnd().split('\n') : [];
      const unpushed = new Set(local.trim().split('\n'));
      result.hasMoreCommits = entries.length > pageSize;
      result.recentCommits = entries.slice(0, pageSize).map(entry => {
        const [hash, author, committedAt, refs, subject] = entry.split('\0');
        // Tag names can contain commas but not spaces. Git separates decorations with ", ".
        const tags = refs.split(', ').filter(ref => ref.startsWith('tag: refs/tags/'))
          .map(ref => ref.slice('tag: refs/tags/'.length));
        return { hash: hash.slice(0, 7), subject, author, committedAt, tags, unpushed: unpushed.has(hash) };
      });
    }
    if (offset) {
      const { historyKey, recentCommits, hasMoreCommits } = result;
      return NextResponse.json({ historyKey, recentCommits, hasMoreCommits });
    }

    const options = ['--relative', '--find-renames', '--numstat', '-z'];
    const [unstaged, staged] = await Promise.all([
      git.raw(['diff', ...options]).catch(() => ''),
      git.raw(['diff', '--cached', ...options]).catch(() => ''),
    ]);
    const diffMap = parseGitNumstat(unstaged, staged);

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

  return NextResponse.json<GitStatusResponse>(result);
}
