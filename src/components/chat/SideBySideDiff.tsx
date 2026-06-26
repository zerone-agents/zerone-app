'use client';

import { cn } from '@/lib/utils';
import { alignHunkRows } from '@/lib/diff-parser';
import type { ParsedDiffHunk, AlignedDiffRow } from '@/lib/diff-parser';

interface SideBySideDiffProps {
  hunks: ParsedDiffHunk[];
  inline?: boolean;
}

function LineGutter({ line }: { line?: number | null }) {
  return (
    <div className="select-none w-10 shrink-0 pr-2 pl-1 text-right text-muted-foreground/60 font-mono">
      {line ?? ''}
    </div>
  );
}

function CodeCell({
  content,
}: {
  content?: string;
}) {
  return (
    <div className="flex-1 px-2 font-mono whitespace-pre-wrap break-all">
      {content ?? ''}
    </div>
  );
}

function InlineRow({ row }: { row: AlignedDiffRow }) {
  if (row.type === 'context') {
    return (
      <div className="min-h-[1.25rem] flex">
        <LineGutter line={row.oldLine} />
        <div className="select-none w-6 shrink-0 pr-1 pl-1 text-center text-muted-foreground/40 font-mono"> </div>
        <CodeCell content={row.oldContent} />
      </div>
    );
  }

  return (
    <div className="min-h-[1.25rem]">
      {row.oldContent !== undefined && (
        <div className={cn('flex', (row.type === 'remove' || row.type === 'change') && 'bg-status-error-muted text-status-error-foreground')}>
          <LineGutter line={row.oldLine} />
          <div className="select-none w-6 shrink-0 pr-1 pl-1 text-center text-muted-foreground/40 font-mono">-</div>
          <CodeCell content={row.oldContent} />
        </div>
      )}
      {row.newContent !== undefined && (
        <div className={cn('flex', (row.type === 'add' || row.type === 'change') && 'bg-status-success-muted text-status-success-foreground')}>
          <LineGutter line={row.newLine} />
          <div className="select-none w-6 shrink-0 pr-1 pl-1 text-center text-muted-foreground/40 font-mono">+</div>
          <CodeCell content={row.newContent} />
        </div>
      )}
    </div>
  );
}

function rowClass(type: AlignedDiffRow['type'], side: 'old' | 'new' | 'inline', hasContent: boolean) {
  if (!hasContent) return 'flex min-h-[1.25rem] min-w-0';

  if (side === 'old') {
    return cn(
      'flex min-h-[1.25rem] min-w-0',
      (type === 'remove' || type === 'change') && 'bg-status-error-muted text-status-error-foreground'
    );
  }

  if (side === 'new') {
    return cn(
      'flex min-h-[1.25rem] min-w-0',
      (type === 'add' || type === 'change') && 'bg-status-success-muted text-status-success-foreground'
    );
  }

  return cn(
    'flex min-h-[1.25rem] min-w-0',
    type === 'add' && 'bg-status-success-muted text-status-success-foreground',
    type === 'remove' && 'bg-status-error-muted text-status-error-foreground',
    type === 'change' && 'bg-status-warning-muted text-status-warning-foreground'
  );
}

export function SideBySideDiff({ hunks, inline }: SideBySideDiffProps) {
  return (
    <div className="rounded border border-border/60 bg-muted/30 text-xs">
      {hunks.map((hunk, hIdx) => {
        const rows = alignHunkRows(hunk);
        return (
          <div key={hIdx} className="min-w-0">
            <div className="px-2 py-0.5 text-muted-foreground font-mono border-b border-border/40 bg-muted/50">
              {hunk.header}
            </div>
            {inline ? (
              <div className="border-b border-border/40">
                {rows.map((row, rIdx) => (
                  <InlineRow key={rIdx} row={row} />
                ))}
              </div>
            ) : (
              <div className="grid grid-cols-2 border-b border-border/40">
                {rows.map((row, rIdx) => (
                  <div key={rIdx} className="contents">
                    <div className={cn(rowClass(row.type, 'old', row.oldContent !== undefined), 'border-r border-border/40')}>
                      <LineGutter line={row.oldLine} />
                      <CodeCell content={row.oldContent} />
                    </div>
                    <div className={rowClass(row.type, 'new', row.newContent !== undefined)}>
                      <LineGutter line={row.newLine} />
                      <CodeCell content={row.newContent} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
