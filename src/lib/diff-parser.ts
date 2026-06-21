export type DiffLineType = 'context' | 'add' | 'remove' | 'hunk';

export interface ParsedDiffLine {
  type: DiffLineType;
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface ParsedDiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: ParsedDiffLine[];
}

export interface ParsedDiff {
  hunks: ParsedDiffHunk[];
  additions: number;
  deletions: number;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseUnifiedDiff(diff: string): ParsedDiff {
  const lines = diff.split('\n');
  const hunks: ParsedDiffHunk[] = [];
  let currentHunk: ParsedDiffHunk | null = null;
  let additions = 0;
  let deletions = 0;

  for (const rawLine of lines) {
    if (rawLine.startsWith('@@')) {
      const match = HUNK_HEADER_RE.exec(rawLine);
      if (match) {
        if (currentHunk) hunks.push(currentHunk);
        const oldStart = parseInt(match[1], 10);
        const oldCount = parseInt(match[2] || '1', 10);
        const newStart = parseInt(match[3], 10);
        const newCount = parseInt(match[4] || '1', 10);
        currentHunk = {
          header: rawLine,
          oldStart,
          oldCount,
          newStart,
          newCount,
          lines: [],
        };
      }
      continue;
    }

    if (!currentHunk) continue;

    const marker = rawLine.charAt(0);
    const content = rawLine.slice(1);

    if (marker === ' ') {
      currentHunk.lines.push({
        type: 'context',
        content: rawLine.length === 0 ? '' : content,
        oldLine: currentHunk.oldStart + currentHunk.lines.filter(l => l.type === 'context' || l.type === 'remove').length,
        newLine: currentHunk.newStart + currentHunk.lines.filter(l => l.type === 'context' || l.type === 'add').length,
      });
    } else if (marker === '+') {
      additions++;
      currentHunk.lines.push({
        type: 'add',
        content,
        newLine: currentHunk.newStart + currentHunk.lines.filter(l => l.type === 'context' || l.type === 'add').length,
      });
    } else if (marker === '-') {
      deletions++;
      currentHunk.lines.push({
        type: 'remove',
        content,
        oldLine: currentHunk.oldStart + currentHunk.lines.filter(l => l.type === 'context' || l.type === 'remove').length,
      });
    }
  }

  if (currentHunk) hunks.push(currentHunk);

  return { hunks, additions, deletions };
}

export interface AlignedDiffRow {
  type: 'context' | 'add' | 'remove';
  oldLine?: number | null;
  oldContent?: string;
  newLine?: number | null;
  newContent?: string;
}

export function alignHunkRows(hunk: ParsedDiffHunk): AlignedDiffRow[] {
  const rows: AlignedDiffRow[] = [];
  const buffer: ParsedDiffLine[] = [];

  const flushBuffer = () => {
    if (buffer.length === 0) return;

    const removes = buffer.filter(l => l.type === 'remove');
    const adds = buffer.filter(l => l.type === 'add');
    const max = Math.max(removes.length, adds.length);

    for (let i = 0; i < max; i++) {
      rows.push({
        type: removes[i] && adds[i] ? 'context' : (removes[i] ? 'remove' : 'add'),
        oldLine: removes[i]?.oldLine ?? null,
        oldContent: removes[i]?.content,
        newLine: adds[i]?.newLine ?? null,
        newContent: adds[i]?.content,
      });
    }

    buffer.length = 0;
  };

  for (const line of hunk.lines) {
    if (line.type === 'hunk') continue;

    if (line.type === 'context') {
      flushBuffer();
      rows.push({
        type: 'context',
        oldLine: line.oldLine,
        oldContent: line.content,
        newLine: line.newLine,
        newContent: line.content,
      });
    } else {
      buffer.push(line);
    }
  }

  flushBuffer();
  return rows;
}
