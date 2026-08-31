import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

import { getCommitFileDiff, listCommitFiles } from '@/lib/git-commit';

let repo = '';
let commit = '';

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
}

before(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-git-commit-'));
  git('init');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test User');

  fs.writeFileSync(path.join(repo, 'changed.txt'), 'before\n');
  fs.writeFileSync(path.join(repo, 'deleted.txt'), 'remove me\n');
  git('add', '.');
  git('commit', '-m', 'base');

  fs.writeFileSync(path.join(repo, 'changed.txt'), 'after\nsecond line\n');
  fs.writeFileSync(path.join(repo, 'added.txt'), 'new file\n');
  fs.writeFileSync(path.join(repo, '基础.md'), '中文内容\n');
  fs.unlinkSync(path.join(repo, 'deleted.txt'));
  git('add', '-A');
  git('commit', '-m', 'change files');
  commit = git('rev-parse', 'HEAD');
});

after(() => {
  fs.rmSync(repo, { force: true, recursive: true });
});

test('lists files and line counts introduced by a commit', async () => {
  const files = await listCommitFiles(repo, commit.slice(0, 7));

  assert.deepEqual(
    files.map(({ path: filePath, status }) => ({ path: filePath, status })),
    [
      { path: 'added.txt', status: 'A' },
      { path: 'changed.txt', status: 'M' },
      { path: 'deleted.txt', status: 'D' },
      { path: '基础.md', status: 'A' },
    ],
  );
  assert.deepEqual(
    files.map(({ additions, deletions }) => ({ additions, deletions })),
    [
      { additions: 1, deletions: 0 },
      { additions: 2, deletions: 1 },
      { additions: 0, deletions: 1 },
      { additions: 1, deletions: 0 },
    ],
  );
});

test('returns a committed file diff for a Unicode path', async () => {
  const result = await getCommitFileDiff(repo, commit, '基础.md');

  assert.equal(result.path, '基础.md');
  assert.equal(result.status, 'A');
  assert.match(result.diff, /\+中文内容/);
});

test('returns the selected file diff against the commit first parent', async () => {
  const result = await getCommitFileDiff(repo, commit, 'changed.txt');

  assert.equal(result.status, 'M');
  assert.equal(result.additions, 2);
  assert.equal(result.deletions, 1);
  assert.match(result.diff, /-before/);
  assert.match(result.diff, /\+after/);
  assert.match(result.diff, /\+second line/);
});

test('rejects values that are not commit hashes', async () => {
  await assert.rejects(() => listCommitFiles(repo, '--output=/tmp/nope'), /Invalid commit/);
});
