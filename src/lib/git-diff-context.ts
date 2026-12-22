import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseUnifiedDiff, type ParsedDiffHunk } from '@/lib/diff-parser';
import type { GitFileDiffResponse } from '@/types';

const run = promisify(execFile);
const MAX_DIFF_BYTES = 1024 * 1024;
const MAX_CONTEXT_BYTES = 512 * 1024;
const MAX_CONTEXT_LINES = 20_000;
type Context = NonNullable<GitFileDiffResponse['context']>;

// -z separates Git's raw file records from the patch with a double NUL. This
// gives us the exact preimage of each diff without trusting text in the patch.
export function filePatchArgs(filePath: string, oldPath?: string) {
  // Git applies pathspecs before detecting renames. Both sides must be in scope.
  const paths = [`:(literal)${filePath}`];
  if (oldPath) {
    paths.push(`:(literal)${oldPath}`);
    // A literal path also matches descendants when the other side is a directory.
    // Never exclude the rename itself when a file moves into or out of that directory.
    if (!filePath.startsWith(oldPath + '/')) paths.push(`:(exclude,literal)${oldPath}/`);
    if (!oldPath.startsWith(filePath + '/')) paths.push(`:(exclude,literal)${filePath}/`);
  }
  return [
    '--patch-with-raw', '-z', '--no-abbrev', '--no-color', '--no-textconv', '--no-ext-diff',
    ...(oldPath ? ['--diff-filter=R'] : []),
    '--', ...paths,
  ];
}

function unpackPatch(raw: string, filePath: string, oldPath?: string) {
  const boundary = raw.indexOf('\0\0');
  if (boundary < 0) return { diff: raw };
  const diff = raw.slice(boundary + 2);
  const [record, first, second, extra] = raw.slice(0, boundary).split('\0');
  // Only read the preimage of a single regular file with the expected path(s).
  const match = /^:100(?:644|755) 100(?:644|755) ([a-f0-9]{40}|[a-f0-9]{64}) (?:[a-f0-9]{40}|[a-f0-9]{64}) (M|R\d{3})$/.exec(record);
  if (!match || extra !== undefined) return { diff };
  const matchesPath = match[2] === 'M'
    ? first === filePath && second === undefined
    : first === oldPath && second === filePath;
  return { diff, blob: matchesPath ? match[1] : undefined };
}

async function readBlobLines(baseDir: string, blob: string) {
  try {
    const { stdout } = await run('git', ['--no-replace-objects', 'cat-file', 'blob', blob], {
      cwd: baseDir, encoding: 'buffer', maxBuffer: MAX_CONTEXT_BYTES, timeout: 3000,
    });
    if (stdout.includes(0)) return;
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout);
    const lines = text.split('\n', MAX_CONTEXT_LINES + 2);
    if (lines.at(-1) === '') lines.pop();
    if (lines.length <= MAX_CONTEXT_LINES) return lines;
  } catch {
    // A missing, oversized or undecodable blob must not break normal diff viewing.
  }
}

function hiddenLines(lines: string[], hunks: ParsedDiffHunk[]): Context | undefined {
  let oldStart = 1;
  let newStart = 1;
  const context: Context = [];
  for (const hunk of hunks) {
    // A zero-length unified range points to the line *before* the gap.
    const oldFirst = hunk.oldStart + Number(hunk.oldCount === 0);
    const newFirst = hunk.newStart + Number(hunk.newCount === 0);
    if (oldFirst < oldStart || oldFirst - oldStart !== newFirst - newStart
      || oldFirst + hunk.oldCount > lines.length + 1) return;
    if (hunk.lines.some(line => line.oldLine !== undefined && lines[line.oldLine - 1] !== line.content)) return;
    context.push(oldFirst > oldStart
      ? { before: { oldStart, newStart, lines: lines.slice(oldStart - 1, oldFirst - 1) } }
      : {});
    oldStart = oldFirst + hunk.oldCount;
    newStart = newFirst + hunk.newCount;
  }
  if (oldStart <= lines.length) {
    context[context.length - 1].after = { oldStart, newStart, lines: lines.slice(oldStart - 1) };
  }
  if (Buffer.byteLength(JSON.stringify(context)) <= MAX_CONTEXT_BYTES) return context;
}

/** Staged and unstaged patches have independent preimages and line numbers. */
export async function trackedFileDiff(baseDir: string, filePath: string, rawPatches: string[], oldPath?: string) {
  const patches = rawPatches.filter(Boolean).map(raw => unpackPatch(raw, filePath, oldPath));
  let diff = patches.map(patch => patch.diff).join('\n');
  const truncated = Buffer.byteLength(diff) > MAX_DIFF_BYTES;
  if (truncated) {
    diff = new TextDecoder().decode(Buffer.from(diff).subarray(0, MAX_DIFF_BYTES), { stream: true });
  }
  const binary = /^Binary files .* differ$/m.test(diff) || diff.includes('\0');
  const result = { diff, binary, truncated, additions: 0, deletions: 0 };
  if (binary || !diff) return result;
  if (truncated) {
    const { additions, deletions } = parseUnifiedDiff(diff);
    return { ...result, additions, deletions };
  }

  const context: Context = [];
  for (const patch of patches) {
    const { hunks, additions, deletions } = parseUnifiedDiff(patch.diff);
    result.additions += additions;
    result.deletions += deletions;
    if (!hunks.length) continue;
    const lines = patch.blob ? await readBlobLines(baseDir, patch.blob) : undefined;
    const gaps = lines && hiddenLines(lines, hunks);
    context.push(...(gaps ?? hunks.map(() => ({}))));
  }
  return context.some(gap => gap.before || gap.after) ? { ...result, context } : result;
}
