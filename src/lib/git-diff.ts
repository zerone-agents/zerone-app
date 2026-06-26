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
