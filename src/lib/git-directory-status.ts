import type { SimpleGit } from 'simple-git';

// Porcelain v2 keeps branch information and exact filenames in one snapshot.
// With -z, a rename's destination is followed by a separate source field.
export async function getDirectoryGitStatus(git: SimpleGit) {
  const [output, rawPrefix] = await Promise.all([
    git.raw(['status', '--porcelain=v2', '--branch', '-uall', '-z', '--find-renames', '--', '.']),
    git.raw(['rev-parse', '--show-prefix']),
  ]);
  const prefix = rawPrefix.replace(/\r?\n$/, '');
  const status = { oid: '', current: '', detached: false, tracking: '', ahead: 0, behind: 0 };
  const files: { path: string; from?: string; index: string; working_dir: string }[] = [];
  const fields = output.split('\0');
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (field.startsWith('# branch.oid ')) {
      status.oid = field.slice('# branch.oid '.length);
    } else if (field.startsWith('# branch.head ')) {
      status.current = field.slice('# branch.head '.length);
      status.detached = status.current === '(detached)';
    } else if (field.startsWith('# branch.upstream ')) {
      status.tracking = field.slice('# branch.upstream '.length);
    } else if (field.startsWith('# branch.ab ')) {
      const [, , ahead, behind] = field.split(' ');
      status.ahead = Number(ahead);
      status.behind = -Number(behind);
    } else if (field.startsWith('? ')) {
      const name = field.slice(2);
      if (name.startsWith(prefix)) files.push({ path: name.slice(prefix.length), index: '?', working_dir: '?' });
    } else if (/^[12u] /.test(field)) {
      // Ordinary, renamed/copied and unmerged records have different fixed headers.
      const headerLength = field[0] === '1' ? 8 : field[0] === '2' ? 9 : 10;
      const name = field.split(' ').slice(headerLength).join(' ');
      const from = field[0] === '2' ? fields[++i] : undefined;
      if (!name.startsWith(prefix)) continue;
      files.push({
        path: name.slice(prefix.length),
        from: from?.startsWith(prefix) ? from.slice(prefix.length) : undefined,
        index: field[2] === '.' ? ' ' : field[2],
        working_dir: field[3] === '.' ? ' ' : field[3],
      });
    }
  }
  return { status, files, prefix };
}
