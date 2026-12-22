import path from 'path';
import simpleGit, { type SimpleGit } from 'simple-git';
import { parseGitNumstat } from '@/lib/git-diff';
import { readFilePatch, trackedFileDiff } from '@/lib/git-diff-context';
import { isPathSafe } from '@/lib/files';
import type { GitChangedFile, GitFileDiffResponse } from '@/types';

const COMMIT_PATTERN = /^[0-9a-fA-F]{7,40}$/;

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

async function rawCommitDiff(git: SimpleGit, range: CommitRange, args: string[]): Promise<string> {
  const gitConfig = ['--no-replace-objects', '-c', 'core.quotePath=false'];
  if (range.parent) {
    return git.raw([...gitConfig, 'diff', '--relative', '--find-renames', range.parent, range.commit, ...args]);
  }
  return git.raw([...gitConfig, 'show', '--relative', '--format=', '--find-renames', range.commit, ...args]);
}

async function commitPaths(git: SimpleGit, range: CommitRange) {
  const output = await rawCommitDiff(git, range, ['--name-status', '-z']);
  const fields = output.split('\0');
  const files: { path: string; oldPath?: string; status: string }[] = [];
  for (let i = 0; i < fields.length && fields[i];) {
    const status = fields[i++].charAt(0);
    const oldPath = status === 'R' || status === 'C' ? fields[i++] : undefined;
    files.push({ status, oldPath, path: fields[i++] });
  }
  return files;
}

export async function listCommitFiles(baseDir: string, commit: string): Promise<GitChangedFile[]> {
  const git = simpleGit({ baseDir });
  if (!(await git.checkIsRepo())) throw new Error('Not a git repository');
  const range = await resolveCommitRange(git, commit);
  const [files, numstat] = await Promise.all([
    commitPaths(git, range),
    rawCommitDiff(git, range, ['--numstat', '-z']),
  ]);
  const stats = parseGitNumstat(numstat);
  return files.map((file) => ({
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
  const files = await commitPaths(git, range);
  const file = files.find((item) => item.path === filePath);
  if (!file) throw new Error('File is not part of commit');

  const oldPath = file.status === 'R' ? file.oldPath : undefined;
  const patch = await readFilePatch(args => rawCommitDiff(git, range, args), filePath, oldPath);
  return {
    path: filePath,
    oldPath,
    status: file.status,
    ...await trackedFileDiff(baseDir, filePath, [patch], oldPath),
  };
}
