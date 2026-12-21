import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { NextRequest } from 'next/server';
import { GET as getStatus } from '@/app/api/git/status/route';
import { GET as getDiff } from '@/app/api/git/diff/route';
import { GET as getCommitFiles } from '@/app/api/git/commit-files/route';
import type { GitStatusResponse } from '@/types';

function repository(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-workspace-git-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const dir = path.join(root, 'sub dir');
  fs.mkdirSync(dir);
  return { root, dir, git };
}

function request(route: string, dir: string, params: Record<string, string> = {}) {
  return new NextRequest(`http://localhost/api/git/${route}?${new URLSearchParams({ dir, ...params })}`);
}

test('probe distinguishes a non-repository from a new worktree without requiring commits or changes', async t => {
  const { root, dir, git } = repository(t);
  const probe = async (cwd: string) => (await getStatus(request('status', cwd, { probe: '1' }))).json();
  assert.deepEqual(await probe(dir), { isRepo: false });
  assert.deepEqual(await probe(path.join(root, 'missing')), { isRepo: false });
  git('init', '-q');
  assert.deepEqual(await probe(root), { isRepo: true });
  assert.deepEqual(await probe(dir), { isRepo: true });
  const status = await (await getStatus(request('status', dir))).json();
  assert.equal(status.isRepo, true);
  assert.deepEqual(status.changedFiles, []);
});

test('a workspace subdirectory scopes working changes, commit history and both diff previews', async t => {
  const { root, dir, git } = repository(t);
  git('init', '-q');
  const commit = (subject: string) => {
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', subject);
    return git('rev-parse', 'HEAD');
  };
  fs.writeFileSync(path.join(dir, 'file.txt'), 'inside\n');
  fs.writeFileSync(path.join(root, 'file.txt'), 'outside\n');
  const initial = commit('initial');
  fs.writeFileSync(path.join(dir, 'file.txt'), 'committed\n');
  fs.writeFileSync(path.join(root, 'file.txt'), 'outside changed\n');
  const hash = commit('mixed changes');
  fs.writeFileSync(path.join(root, 'other.txt'), 'outside only\n');
  commit('outside only');
  fs.writeFileSync(path.join(root, 'file.txt'), 'unrelated\n');
  fs.writeFileSync(path.join(dir, 'file.txt'), 'staged\n');
  git('add', 'sub dir/file.txt');
  fs.writeFileSync(path.join(dir, 'file.txt'), 'working\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'one\ntwo\n');

  const status: GitStatusResponse = await (await getStatus(request('status', dir))).json();
  assert.deepEqual(status.changedFiles, [
    { path: 'file.txt', status: 'M', additions: 2, deletions: 2 },
    { path: 'new.txt', status: '?', additions: 2, deletions: 0 },
  ]);
  assert.deepEqual(status.recentCommits.map(c => c.hash), [hash.slice(0, 7), initial.slice(0, 7)]);
  for (const revision of [initial, hash]) {
    const { files } = await (await getCommitFiles(request('commit-files', dir, { hash: revision }))).json();
    assert.deepEqual(files.map((file: { path: string }) => file.path), ['file.txt']);
  }
  const diff = async (params: Record<string, string>) => (await getDiff(request('diff', dir, params))).json();
  const tracked = await diff({ path: 'file.txt' });
  assert.equal(tracked.status, 'M');
  assert.match(tracked.diff, /\+staged/);
  assert.match(tracked.diff, /\+working/);
  const untracked = await diff({ path: 'new.txt' });
  assert.equal(untracked.status, '?');
  assert.match(untracked.diff, /\+two/);
  const historical = await diff({ path: 'file.txt', commit: hash });
  assert.match(historical.diff, /\+committed/);
  assert.doesNotMatch(historical.diff, /outside/);
  assert.equal((await getDiff(request('diff', dir, { path: '../file.txt' }))).status, 400);
});
