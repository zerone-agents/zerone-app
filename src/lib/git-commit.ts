import path from 'path';
import simpleGit, { type SimpleGit } from 'simple-git';
import { parseUnifiedDiff } from '@/lib/diff-parser';
import { isPathSafe } from '@/lib/files';
import type { GitChangedFile, GitFileDiffResponse } from '@/types';

const COMMIT_PATTERN = /^[0-9a-fA-F]{7,40}$/;
const MAX_DIFF_BYTES = 1024 * 1024;

interface CommitRange {
  commit: string;
  parent?: string;
}

function validateCommit(commit: string): void {
  if (!COMMIT_PATTERN.test(commit)) throw new Error('Invalid commit');
}

async function resolveCommitRange(git: SimpleGit, commit: string): Promise<CommitRange> {
  validateCommit(commit);
  const resolved = (await git.revparse([`${commit}^{commit}`])).trim();
  const parents = (await git.raw(['rev-list', '--parents', '-n', '1', resolved])).trim().split(/\s+/);
  return { commit: resolved, parent: parents[1] };
}

function parseNameStatus(output: string): Array<{ path: string; oldPath?: string; status: string }> {
  return output.trim().split('\n').filter(Boolean).map((line) => {
    const [rawStatus, ...paths] = line.split('\t');
    const status = rawStatus.charAt(0);
    if ((status === 'R' || status === 'C') && paths.length >= 2) {
      return { status, oldPath: paths[0], path: paths[1] };
    }
    return { status, path: paths[0] };
  });
}

function parseNumstat(output: string): Map<string, { additions?: number; deletions?: number }> {
  const stats = new Map<string, { additions?: number; deletions?: number }>();
  for (const line of output.trim().split('\n').filter(Boolean)) {
    const [added, deleted, ...pathParts] = line.split('\t');
    const filePath = pathParts.at(-1);
    if (!filePath) continue;
    stats.set(filePath, {
      additions: added === '-' ? undefined : Number(added),
      deletions: deleted === '-' ? undefined : Number(deleted),
    });
  }
  return stats;
}

async function rawCommitDiff(git: SimpleGit, range: CommitRange, args: string[]): Promise<string> {
  const gitConfig = ['-c', 'core.quotePath=false'];
  if (range.parent) {
    return git.raw([...gitConfig, 'diff', '--relative', '--find-renames', range.parent, range.commit, ...args]);
  }
  return git.raw([...gitConfig, 'show', '--relative', '--format=', '--find-renames', range.commit, ...args]);
}

export async function listCommitFiles(baseDir: string, commit: string): Promise<GitChangedFile[]> {
  const git = simpleGit({ baseDir });
  if (!(await git.checkIsRepo())) throw new Error('Not a git repository');
  const range = await resolveCommitRange(git, commit);
  const [nameStatus, numstat] = await Promise.all([
    rawCommitDiff(git, range, ['--name-status']),
    rawCommitDiff(git, range, ['--numstat']),
  ]);
  const stats = parseNumstat(numstat);
  return parseNameStatus(nameStatus).map((file) => ({
    path: file.path,
    status: file.status,
    ...stats.get(file.path),
  }));
}

export async function getCommitFileDiff(
  baseDir: string,
  commit: string,
  filePath: string,
): Promise<GitFileDiffResponse> {
  const absolutePath = path.resolve(baseDir, filePath);
  if (!isPathSafe(baseDir, absolutePath)) throw new Error('Path outside repository');

  const git = simpleGit({ baseDir });
  if (!(await git.checkIsRepo())) throw new Error('Not a git repository');
  const range = await resolveCommitRange(git, commit);
  const files = await listCommitFiles(baseDir, range.commit);
  const file = files.find((item) => item.path === filePath);
  if (!file) throw new Error('File is not part of commit');

  let diff = await rawCommitDiff(git, range, ['--', `:(literal)${filePath}`]);
  const binary = diff.includes('Binary files');
  let truncated = false;
  if (Buffer.byteLength(diff) > MAX_DIFF_BYTES) {
    diff = Buffer.from(diff).subarray(0, MAX_DIFF_BYTES).toString('utf8');
    truncated = true;
  }
  const parsed = binary || !diff ? { additions: 0, deletions: 0 } : parseUnifiedDiff(diff);
  return {
    path: filePath,
    status: file.status,
    diff,
    additions: parsed.additions,
    deletions: parsed.deletions,
    binary,
    truncated,
  };
}
