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
import type { GitCommit, GitFileDiffResponse, GitStatusResponse } from '@/types';

function repository(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-workspace-git-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const dir = path.join(root, 'sub dir');
  fs.mkdirSync(dir);
  const commit = (subject: string) => {
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', subject);
    return git('rev-parse', 'HEAD');
  };
  const diff = async (filePath: string, revision?: string): Promise<GitFileDiffResponse> => {
    const params: Record<string, string> = { path: filePath };
    if (revision) params.commit = revision;
    const response = await getDiff(request('diff', dir, params));
    assert.equal(response.status, 200);
    return response.json();
  };
  return { root, dir, git, commit, diff };
}

function request(route: string, dir: string, params: Record<string, string> = {}) {
  return new NextRequest(`http://localhost/api/git/${route}?${new URLSearchParams({ dir, ...params })}`);
}

async function assertRepositoryStatus(dir: string, expected: boolean | 'unavailable') {
  for (const probe of [true, false]) {
    const response = await getStatus(request('status', dir, probe ? { probe: '1' } : {}));
    assert.equal(response.status, expected === 'unavailable' ? 503 : 200, `${probe ? 'probe' : 'status'} in ${dir}`);
    const body = await response.json();
    if (expected === 'unavailable') {
      assert.ok(body.error);
      assert.ok(!('isRepo' in body));
    } else {
      assert.equal(body.isRepo, expected);
    }
  }
}

test('probe distinguishes a non-repository from a new worktree without requiring commits or changes', async t => {
  const { root, dir, git } = repository(t);
  const probe = async (cwd: string) => (await getStatus(request('status', cwd, { probe: '1' }))).json();
  await assertRepositoryStatus(dir, false);
  assert.deepEqual(await probe(path.join(root, 'missing')), { isRepo: false });
  git('init', '-q');
  assert.deepEqual(await probe(root), { isRepo: true });
  assert.deepEqual(await probe(dir), { isRepo: true });
  const status = await (await getStatus(request('status', dir))).json();
  assert.equal(status.isRepo, true);
  assert.deepEqual(status.changedFiles, []);
  fs.rmdirSync(dir);
  await assertRepositoryStatus(dir, false);
});

test('a linked subdirectory distinguishes incomplete metadata from a removed repository', async t => {
  const { root, dir, git } = repository(t);
  git('init', '-q');
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'zerone-workspace-link-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  const link = path.join(outside, 'project');
  fs.symlinkSync(dir, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assertRepositoryStatus(link, true);

  const metadata = path.join(root, '.git');
  fs.renameSync(path.join(metadata, 'objects'), path.join(metadata, 'objects.offline'));
  await assertRepositoryStatus(link, 'unavailable');
  fs.renameSync(metadata, path.join(root, 'former-metadata'));
  await assertRepositoryStatus(link, false);
});

test('probe and full status report temporary Git failures without declaring the workspace non-Git', async t => {
  const { root, dir, git } = repository(t);
  git('init', '-q');
  await assertRepositoryStatus(dir, true);
  const originalPath = process.env.PATH;
  assert.ok(originalPath);
  try {
    process.env.PATH = dir;
    await assertRepositoryStatus(dir, 'unavailable');
  } finally {
    process.env.PATH = originalPath;
  }
  await assertRepositoryStatus(dir, true);

  // Git can also exit 128 for errors unrelated to repository detection.
  fs.writeFileSync(path.join(root, '.git', 'config'), '[invalid');
  await assertRepositoryStatus(dir, 'unavailable');
});

for (const target of ['.git', '.git/objects', '.git/refs']) {
  test(`inaccessible ${target} is temporary in both the repository root and a subdirectory`, {
    skip: process.platform === 'win32' || process.getuid?.() === 0,
  }, async t => {
    const { root, dir, git, commit } = repository(t);
    git('init', '-q');
    fs.writeFileSync(path.join(dir, 'file.txt'), 'tracked\n');
    commit('initial');
    const metadata = path.join(root, target);
    const mode = fs.statSync(metadata).mode;
    for (const cwd of [root, dir]) await assertRepositoryStatus(cwd, true);
    try {
      fs.chmodSync(metadata, mode & ~0o111);
      if (target !== '.git') fs.accessSync(path.join(root, '.git', 'HEAD'), fs.constants.R_OK);
      for (const cwd of [root, dir]) await assertRepositoryStatus(cwd, 'unavailable');
    } finally {
      fs.chmodSync(metadata, mode);
    }
    for (const cwd of [root, dir]) await assertRepositoryStatus(cwd, true);
  });
}

test('full status does not report a clean tree when the repository exists but its index is unreadable', async t => {
  const { root, dir, git } = repository(t);
  git('init', '-q');
  fs.writeFileSync(path.join(root, '.git', 'index'), 'invalid');
  const probe = await getStatus(request('status', dir, { probe: '1' }));
  assert.deepEqual(await probe.json(), { isRepo: true });
  const response = await getStatus(request('status', dir));
  assert.equal(response.status, 503);
  assert.ok(!('isRepo' in await response.json()));
});

test('commit details include author, commit time and only tags pointing to that revision', async t => {
  const { dir, git, commit } = repository(t);
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'file'), 'one');
  commit('first');
  git('tag', 'release/v1,stable');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'tag', '-a', 'v1', '-m', 'release');
  git('branch', 'not-a-tag');
  fs.writeFileSync(path.join(dir, 'file'), 'two');
  commit('second');
  const status: GitStatusResponse = await (await getStatus(request('status', dir))).json();
  const [latest, tagged] = status.recentCommits;
  assert.deepEqual(latest.tags, []);
  assert.deepEqual(tagged.tags.slice().sort(), ['release/v1,stable', 'v1']);
  assert.equal(tagged.author, 'Test');
  assert.equal(tagged.committedAt, git('log', '-1', '--format=%cI', 'HEAD~1'));
});

test('deepening a shallow clone invalidates history without moving HEAD', async t => {
  const { root, dir, git, commit } = repository(t);
  git('init', '-q');
  for (let i = 0; i < 32; i++) {
    fs.writeFileSync(path.join(dir, 'file'), String(i));
    commit(String(i));
  }
  const clone = path.join(root, 'clone');
  git('clone', '-q', '--no-local', '--depth=30', root, clone);
  const alias = path.join(root, 'alias');
  fs.symlinkSync(path.join(clone, path.basename(dir)), alias, process.platform === 'win32' ? 'junction' : 'dir');
  const status = async (cwd = clone): Promise<GitStatusResponse> => (await getStatus(request('status', cwd))).json();
  const initial = await status();
  const viaAlias = await status(alias);
  assert.equal(initial.hasMoreCommits, false);
  assert.equal(viaAlias.recentCommits.length, 30);
  git('-C', clone, 'fetch', '--deepen=1');
  const deeper = await status();
  assert.equal(deeper.hasMoreCommits, true);
  assert.notEqual(deeper.historyKey, initial.historyKey);
  const refreshed = await status(alias);
  assert.equal(refreshed.hasMoreCommits, true);
  assert.notEqual(refreshed.historyKey, viaAlias.historyKey);
  assert.equal((await getStatus(request('status', alias, { offset: '30', historyKey: viaAlias.historyKey! }))).status, 409);
  const params = { offset: '30', historyKey: deeper.historyKey! };
  const page = await (await getStatus(request('status', clone, params))).json();
  assert.equal(page.recentCommits.length, 1);
  git('-C', clone, 'fetch', '--unshallow');
  assert.equal((await getStatus(request('status', clone, params))).status, 409);
});

test('history pages mix local and shared commits without counting changes outside the workspace', async t => {
  const { root, dir, git, commit } = repository(t);
  git('init', '-q', '-b', 'work');
  const hashes: string[] = [];
  for (let i = 0; i < 51; i++) {
    fs.writeFileSync(path.join(dir, 'file'), String(i));
    hashes.unshift(commit('change ' + i).slice(0, 7));
    if (i === 48) git('branch', 'base');
  }
  git('branch', '--set-upstream-to=base');
  fs.writeFileSync(path.join(root, 'outside'), 'other');
  commit('outside');
  const first = await (await getStatus(request('status', dir))).json();
  assert.equal(first.recentCommits.length, 30);
  assert.equal(first.hasMoreCommits, true);
  assert.deepEqual(first.recentCommits.filter((c: GitCommit) => c.unpushed).map((c: GitCommit) => c.hash), hashes.slice(0, 2));
  const params = { offset: '30', historyKey: first.historyKey };
  const next = await (await getStatus(request('status', dir, params))).json();
  assert.equal(next.recentCommits.length, 20);
  assert.equal(next.hasMoreCommits, true);
  const last = await (await getStatus(request('status', dir, { ...params, offset: '50' }))).json();
  assert.equal(last.hasMoreCommits, false);
  assert.deepEqual([...first.recentCommits, ...next.recentCommits, ...last.recentCommits].map(c => c.hash), hashes);
  git('branch', '-f', 'base', 'HEAD');
  assert.equal((await getStatus(request('status', dir, params))).status, 409);
});

test('a workspace subdirectory scopes working changes, commit history and both diff previews', async t => {
  const { root, dir, git, commit } = repository(t);
  git('init', '-q');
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

for (const edited of [false, true]) {
  test(`${edited ? 'edited' : 'pure'} rename counts agree in the staged and committed lists and previews`, async t => {
    const { dir, git, commit, diff } = repository(t);
    git('init', '-q');
    const oldPath = '旧 [1].txt';
    const newPath = 'moved/new name.txt';
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}\n`);
    fs.writeFileSync(path.join(dir, oldPath), lines.join(''));
    commit('base');
    fs.mkdirSync(path.join(dir, 'moved'));
    git('-C', dir, 'mv', oldPath, newPath);
    if (edited) {
      lines.splice(14, 1, 'replacement\n', 'another line\n');
      fs.writeFileSync(path.join(dir, newPath), lines.join(''));
      git('-C', dir, 'add', newPath);
    }
    const additions = edited ? 2 : 0;
    const deletions = edited ? 1 : 0;
    const expected = { path: newPath, status: 'R', additions, deletions };
    const verify = async (revision?: string) => {
      const preview = await diff(newPath, revision);
      assert.equal(preview.status, 'R');
      assert.equal(preview.additions, additions);
      assert.equal(preview.deletions, deletions);
      assert.equal(preview.oldPath, oldPath);
      assert.match(preview.diff, /rename from /);
      assert.doesNotMatch(preview.diff, /new file mode|deleted file mode/);
      if (edited) {
        assert.match(preview.diff, /-line 15\n\+replacement\n\+another line/);
        assert.equal(preview.context?.[0].before?.lines[0], 'line 1');
      } else {
        assert.doesNotMatch(preview.diff, /^@@/m);
      }
      const files = revision
        ? (await (await getCommitFiles(request('commit-files', dir, { hash: revision }))).json()).files
        : (await (await getStatus(request('status', dir))).json()).changedFiles;
      assert.deepEqual(files, [expected]);
    };
    await verify();
    await verify(commit('rename'));
  });
}

test('NUL-delimited status retains tracking and detached branch metadata', async t => {
  const { dir, git, commit } = repository(t);
  git('init', '-q', '-b', 'topic');
  fs.writeFileSync(path.join(dir, 'file'), 'initial\n');
  commit('initial');
  git('branch', 'base');
  git('branch', '--set-upstream-to=base');
  fs.appendFileSync(path.join(dir, 'file'), 'edit\n');
  commit('edit');
  const status = async () => (await getStatus(request('status', dir))).json();
  const tracked = await status();
  assert.deepEqual([tracked.branch, tracked.hasUpstream, tracked.ahead, tracked.behind], ['topic', true, 1, 0]);
  git('checkout', '--detach', '-q');
  const detached = await status();
  assert.deepEqual([detached.branch, detached.detached, detached.hasUpstream], [null, true, false]);
});

test('rename patches preserve embedded carriage returns in staged and committed content', async t => {
  const { dir, git, commit, diff } = repository(t);
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'old'), 'line\n'.repeat(30));
  commit('base');
  git('-C', dir, 'mv', 'old', 'new');
  const line = 'message\rdiff --git example\n';
  fs.appendFileSync(path.join(dir, 'new'), line);
  git('add', '-A');
  const staged = await diff('new');
  const revision = commit('rename');
  for (const preview of [staged, await diff('new', revision)]) {
    assert.equal(preview.oldPath, 'old');
    assert.ok(preview.diff.includes('+' + line));
    assert.deepEqual([preview.additions, preview.deletions], [1, 0]);
  }
});

test('nested renames preserve the full Git pairing even when a sibling is more similar', async t => {
  const { dir, git, commit, diff } = repository(t);
  git('init', '-q');
  const original = Array.from({ length: 30 }, (_, i) => `original ${i}\n`).join('');
  fs.writeFileSync(path.join(dir, 'a'), original);
  fs.writeFileSync(path.join(dir, 'b'), original + 'other\n');
  commit('base');
  fs.renameSync(path.join(dir, 'a'), path.join(dir, 'temp'));
  fs.mkdirSync(path.join(dir, 'a'));
  fs.renameSync(path.join(dir, 'temp'), path.join(dir, 'a/new'));
  fs.renameSync(path.join(dir, 'b'), path.join(dir, 'a/other'));
  fs.appendFileSync(path.join(dir, 'a/new'), 'new1\nnew2\nnew3\n');
  git('add', '-A');
  const verify = async (revision?: string) => {
    const preview = await diff('a/new', revision);
    assert.equal(preview.oldPath, 'a');
    assert.match(preview.diff, /rename to a\/new/);
    assert.match(preview.diff, /\+new1/);
    assert.doesNotMatch(preview.diff, /other/);
    assert.deepEqual([preview.additions, preview.deletions], [3, 0]);
    assert.equal(preview.context?.[0].before?.lines[0], 'original 0');
    const sibling = await diff('a/other', revision);
    assert.equal(sibling.oldPath, 'b');
    assert.equal(sibling.additions, 0);
  };
  await verify();
  await verify(commit('move both'));
});

test('a newline in a renamed path stays intact in status and both previews', {
  skip: process.platform === 'win32',
}, async t => {
  const { dir, git, commit, diff } = repository(t);
  git('init', '-q');
  const name = 'new\nname';
  fs.writeFileSync(path.join(dir, 'old'), 'original\n'.repeat(30));
  commit('base');
  git('-C', dir, 'mv', 'old', name);
  const status = await (await getStatus(request('status', dir))).json();
  assert.deepEqual(status.changedFiles, [{ path: name, status: 'R', additions: 0, deletions: 0 }]);
  const staged = await diff(name);
  const revision = commit('rename');
  for (const preview of [staged, await diff(name, revision)]) {
    assert.deepEqual([preview.path, preview.oldPath, preview.status], [name, 'old', 'R']);
    assert.deepEqual([preview.additions, preview.deletions], [0, 0]);
  }
});

test('unstaged edits after a staged rename count only the edits at the new path', async t => {
  const { dir, git, commit, diff } = repository(t);
  git('init', '-q');
  git('config', 'diff.renames', 'false');
  git('config', 'status.renames', 'true');
  fs.writeFileSync(path.join(dir, 'old.txt'), 'original\n');
  commit('base');
  git('-C', dir, 'mv', 'old.txt', 'new.txt');
  fs.appendFileSync(path.join(dir, 'new.txt'), 'extra\n');
  fs.writeFileSync(path.join(dir, 'old.txt'), 'unrelated\n');
  const preview = await diff('new.txt');
  assert.equal(preview.oldPath, 'old.txt');
  assert.equal(preview.additions, 1);
  assert.equal(preview.deletions, 0);
  assert.match(preview.diff, /\+extra/);
  assert.doesNotMatch(preview.diff, /unrelated|\+original/);
  const status: GitStatusResponse = await (await getStatus(request('status', dir))).json();
  assert.deepEqual(status.changedFiles.find(file => file.path === 'new.txt'),
    { path: 'new.txt', status: 'M', additions: 1, deletions: 0 });
});

test('swapping a file and directory excludes other renames under the same names', async t => {
  const { dir, git, commit, diff } = repository(t);
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'before'), 'original\n');
  fs.mkdirSync(path.join(dir, 'after'));
  fs.writeFileSync(path.join(dir, 'after/other'), 'sibling\n'.repeat(20));
  commit('base');
  fs.renameSync(path.join(dir, 'before'), path.join(dir, 'temp'));
  fs.renameSync(path.join(dir, 'after'), path.join(dir, 'before'));
  fs.renameSync(path.join(dir, 'temp'), path.join(dir, 'after'));
  fs.appendFileSync(path.join(dir, 'before/other'), 'unrelated\n');
  git('-C', dir, 'add', '.');
  const staged = await diff('after');
  const revision = commit('reuse old name');
  for (const preview of [staged, await diff('after', revision)]) {
    assert.equal(preview.oldPath, 'before');
    assert.equal(preview.additions, 0);
    assert.equal(preview.deletions, 0);
    assert.match(preview.diff, /rename to after/);
    assert.doesNotMatch(preview.diff, /unrelated|before\/other/);
  }
});

test('a file moved inside a folder with its old name excludes new sibling files', async t => {
  const { dir, git, commit, diff } = repository(t);
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'before'), 'original\n');
  commit('base');
  fs.renameSync(path.join(dir, 'before'), path.join(dir, 'temp'));
  fs.mkdirSync(path.join(dir, 'before'));
  fs.renameSync(path.join(dir, 'temp'), path.join(dir, 'before/new'));
  fs.writeFileSync(path.join(dir, 'before/other'), 'unrelated\n');
  git('-C', dir, 'add', '.');
  const preview = await diff('before/new');
  assert.equal(preview.oldPath, 'before');
  assert.equal(preview.additions, 0);
  assert.match(preview.diff, /rename to before\/new/);
  assert.doesNotMatch(preview.diff, /unrelated/);
});

test('moves into the workspace never include an old path from outside it', async t => {
  const { root, dir, git, commit, diff } = repository(t);
  git('init', '-q');
  fs.writeFileSync(path.join(root, 'outside.txt'), 'moved\n');
  commit('base');
  git('mv', 'outside.txt', 'sub dir/inside.txt');
  const staged = await diff('inside.txt');
  const revision = commit('move into project');
  for (const preview of [staged, await diff('inside.txt', revision)]) {
    assert.equal(preview.status, 'A');
    assert.equal(preview.oldPath, undefined);
    assert.equal(preview.additions, 1);
    assert.doesNotMatch(preview.diff, /outside\.txt/);
  }
  const { files } = await (await getCommitFiles(request('commit-files', dir, { hash: revision }))).json();
  assert.deepEqual(files, [{ path: 'inside.txt', status: 'A', additions: 1, deletions: 0 }]);
});

test('mixed changes use the index and HEAD independently for hidden lines and coordinates', async t => {
  const { dir, git, commit, diff } = repository(t);
  git('init', '-q');
  git('config', 'diff.context', '3');
  const file = path.join(dir, 'file.txt');
  const original = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  fs.writeFileSync(file, original.join('\n'));
  commit('initial');
  const index = [...original];
  index.splice(7, 1, 'staged A', 'staged B');
  fs.writeFileSync(file, index.join('\n'));
  git('add', 'sub dir/file.txt');
  const staged = {
    before: { oldStart: 1, newStart: 1, lines: original.slice(0, 4) },
    after: { oldStart: 12, newStart: 13, lines: original.slice(11) },
  };
  assert.deepEqual((await diff('file.txt')).context, [staged]);

  const working = [...index];
  working.splice(20, 1);
  fs.writeFileSync(file, working.join('\n'));
  const unstaged = {
    before: { oldStart: 1, newStart: 1, lines: index.slice(0, 17) },
    after: { oldStart: 25, newStart: 24, lines: index.slice(24) },
  };
  const mixed = await diff('file.txt');
  assert.deepEqual(mixed.context, [unstaged, staged]);
  assert.equal(mixed.additions, 2);
  assert.equal(mixed.deletions, 2);
  assert.doesNotMatch(mixed.diff, /\0/);
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'staged only');
  assert.deepEqual((await diff('file.txt')).context, [unstaged]);
});

test('commit context belongs to its parent, with each inter-hunk gap on the following hunk', async t => {
  const { dir, git, commit, diff } = repository(t);
  git('init', '-q');
  git('config', 'diff.context', '3');
  const file = path.join(dir, '历史.txt');
  const original = Array.from({ length: 30 }, (_, i) => `行 ${i + 1}`);
  original[1] = '';
  fs.writeFileSync(file, original.join('\n') + '\n');
  const initial = commit('initial');
  const modified = [...original];
  modified.splice(21, 1);
  modified.splice(7, 1, '第一行', '第二行');
  fs.writeFileSync(file, modified.join('\n') + '\n');
  const revision = commit('two hunks');
  fs.writeFileSync(file, 'unrelated\n');
  commit('latest');
  assert.equal((await diff('历史.txt', initial)).context, undefined);
  assert.deepEqual((await diff('历史.txt', revision)).context, [
    { before: { oldStart: 1, newStart: 1, lines: original.slice(0, 4) } },
    {
      before: { oldStart: 12, newStart: 13, lines: original.slice(11, 18) },
      after: { oldStart: 26, newStart: 26, lines: original.slice(25) },
    },
  ]);
});

test('zero-context insertions and deletions respect empty ranges and ignore patch-like content', async t => {
  const { dir, git, commit, diff } = repository(t);
  git('init', '-q');
  git('config', 'diff.context', '0');
  const file = path.join(dir, 'file.txt');
  const original = ['one', 'two', 'three', 'four', 'five', 'six'];
  fs.writeFileSync(file, original.join('\n'));
  fs.writeFileSync(path.join(dir, 'private.txt'), 'unrelated secret\n');
  commit('initial');
  const unrelated = git('rev-parse', 'HEAD:sub dir/private.txt');
  const modified = [...original];
  modified.splice(4, 1);
  modified.splice(2, 0, 'diff --git a/private.txt b/private.txt', `index ${unrelated}..${unrelated} 100644`);
  fs.writeFileSync(file, modified.join('\n'));
  const result = await diff('file.txt');
  assert.deepEqual(result.context, [
    { before: { oldStart: 1, newStart: 1, lines: ['one', 'two'] } },
    {
      before: { oldStart: 3, newStart: 5, lines: ['three', 'four'] },
      after: { oldStart: 6, newStart: 7, lines: ['six'] },
    },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /unrelated secret/);
});

test('binary, oversized and truncated diffs keep the ordinary preview without hidden lines', async t => {
  const { dir, git, commit, diff } = repository(t);
  git('init', '-q');
  const original = '1\n2\n3\n4\n5\n6\n7\n8\n';
  const huge = 'x'.repeat(512 * 1024);
  const write = (name: string, text: string) => fs.writeFileSync(path.join(dir, name), text);
  write('binary', '\0old');
  write('large', huge + '\n' + original);
  write('truncated', original);
  commit('initial');
  write('binary', '\0new');
  write('large', huge + '\n' + original + 'added\n');
  write('truncated', original + '界'.repeat(400_000));
  const binary = await diff('binary');
  assert.equal(binary.binary, true);
  assert.equal(binary.context, undefined);
  const large = await diff('large');
  assert.match(large.diff, /\+added/);
  assert.equal(large.truncated, false);
  assert.equal(large.context, undefined);
  const truncated = await diff('truncated');
  assert.equal(truncated.truncated, true);
  assert.ok(Buffer.byteLength(truncated.diff) <= 1024 * 1024);
  assert.equal(truncated.context, undefined);
});
