export const RENAME_PATCH_UNAVAILABLE = 'GIT_RENAME_PATCH_UNAVAILABLE';

/** Read Git's --numstat -z output, adding staged and unstaged counts by destination. */
export function parseGitNumstat(...outputs: string[]) {
  const stats = new Map<string, { additions: number; deletions: number }>();
  for (const output of outputs) {
    const fields = output.split('\0');
    for (let i = 0; i < fields.length; i++) {
      const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[i]);
      if (!match) continue;
      const [, added, deleted, name] = match;
      // Renames and copies have an empty name followed by separate old and new paths.
      if (!name) i += 2;
      const destination = name || fields[i];
      if (!destination || added === '-' || deleted === '-') continue;
      const previous = stats.get(destination);
      stats.set(destination, {
        additions: (previous?.additions ?? 0) + Number(added),
        deletions: (previous?.deletions ?? 0) + Number(deleted),
      });
    }
  }
  return stats;
}

/**
 * Builds a unified diff for an untracked file.
 *
 * @param relPath - Relative path of the file (expected to be a plain relative path from git status).
 * @param content - Full content of the untracked file.
 * @returns A unified diff string with all lines as additions.
 */
export function buildUntrackedDiff(relPath: string, content: string): string {
  const normalized = content.replace(/\r\n/g, '\n');
  const header = `--- /dev/null\n+++ b/${escapeDiffPath(relPath)}\n`;

  if (normalized === '') {
    return header;
  }

  const hasTrailingNewline = normalized.endsWith('\n');
  const lines = hasTrailingNewline ? normalized.slice(0, -1).split('\n') : normalized.split('\n');
  const count = lines.length;
  let diff = `${header}@@ -0,0 +1,${count} @@\n`;
  for (const line of lines) {
    diff += `+${line}\n`;
  }
  if (!hasTrailingNewline) {
    diff += '\\ No newline at end of file\n';
  }
  return diff;
}

function escapeDiffPath(path: string): string {
  if (!/[ \t\\"]/.test(path)) {
    return path;
  }
  return '"' + path.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\t/g, '\\t') + '"';
}
