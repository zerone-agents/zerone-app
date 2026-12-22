import type { SimpleGit } from 'simple-git';

/** Git's porcelain status always returns repository-relative paths, even with a pathspec. */
export async function getDirectoryGitStatus(git: SimpleGit) {
  const [status, rawPrefix] = await Promise.all([
    git.status(['--find-renames', '--', '.']),
    git.raw(['rev-parse', '--show-prefix']),
  ]);
  const prefix = rawPrefix.replace(/\r?\n$/, '');
  const files = status.files
    .filter(file => file.path.startsWith(prefix))
    .map(file => ({
      ...file,
      path: file.path.slice(prefix.length),
      from: file.from?.startsWith(prefix) ? file.from.slice(prefix.length) : undefined,
    }));
  return { status, files, prefix };
}
