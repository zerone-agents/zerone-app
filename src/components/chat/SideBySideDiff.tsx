'use client';

import { cn } from '@/lib/utils';
import { useTranslation } from '@/hooks/useTranslation';
import { alignHunkRows } from '@/lib/diff-parser';
import type { ParsedDiffHunk } from '@/lib/diff-parser';

interface SideBySideDiffProps {
  hunks: ParsedDiffHunk[];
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
  type,
  side,
}: {
  content?: string;
  type: 'context' | 'add' | 'remove' | 'change';
  side: 'old' | 'new';
}) {
  const isHighlight =
    (side === 'old' && (type === 'remove' || type === 'change')) ||
    (side === 'new' && (type === 'add' || type === 'change'));
  return (
    <div
      className={cn(
        'flex-1 px-2 font-mono whitespace-pre overflow-x-auto',
        isHighlight &&
          side === 'new' &&
          'bg-status-success-muted text-status-success-foreground',
        isHighlight &&
          side === 'old' &&
          'bg-status-error-muted text-status-error-foreground'
      )}
    >
      {content ?? ''}
    </div>
  );
}

export function SideBySideDiff({ hunks }: SideBySideDiffProps) {
  const { t } = useTranslation();

  return (
    <div className="overflow-x-auto rounded border border-border/60 bg-muted/30 text-xs">
      {hunks.map((hunk, hIdx) => {
        const rows = alignHunkRows(hunk);
        return (
          <div key={hIdx} className="min-w-[32rem]">
            <div className="px-2 py-0.5 text-muted-foreground font-mono border-b border-border/40 bg-muted/50">
              {hunk.header}
            </div>
            <div className="flex border-b border-border/40">
              <div className="flex-1 border-r border-border/40">
                <div className="px-2 py-0.5 text-muted-foreground border-b border-border/40">
                  {t('tool.diff.original')}
                </div>
                {rows.map((row, rIdx) => (
                  <div key={`old-${rIdx}`} className="flex min-h-[1.25rem]">
                    <LineGutter line={row.oldLine} />
                    <CodeCell
                      content={row.oldContent}
                      type={row.type}
                      side="old"
                    />
                  </div>
                ))}
              </div>
              <div className="flex-1">
                <div className="px-2 py-0.5 text-muted-foreground border-b border-border/40">
                  {t('tool.diff.modified')}
                </div>
                {rows.map((row, rIdx) => (
                  <div key={`new-${rIdx}`} className="flex min-h-[1.25rem]">
                    <LineGutter line={row.newLine} />
                    <CodeCell
                      content={row.newContent}
                      type={row.type}
                      side="new"
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
