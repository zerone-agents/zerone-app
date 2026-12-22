'use client';

import { Fragment, memo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowsOutLineVertical } from '@/components/ui/icon';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import { parseUnifiedDiff, alignHunkRows } from '@/lib/diff-parser';
import type { GitDiffContext, GitFileDiffResponse } from '@/types';

const EXPAND_STEP = 20;

function DiffRow({ type, oldLine, newLine, content }: {
  type: 'context' | 'add' | 'remove';
  oldLine?: number | null;
  newLine?: number | null;
  content?: string;
}) {
  const isAdd = type === 'add';
  const isRemove = type === 'remove';
  const numberCell = 'w-12 select-none border-r border-border/40 px-2 py-0 text-right tabular-nums';
  return (
    <tr className={cn(isAdd && 'bg-status-success/10', isRemove && 'bg-status-error/10')}>
      <td className={cn(numberCell, isRemove ? 'text-status-error-foreground' : 'text-muted-foreground')}>
        {oldLine}
      </td>
      <td className={cn(numberCell, isAdd ? 'text-status-success-foreground' : 'text-muted-foreground')}>
        {newLine}
      </td>
      <td className="min-w-0 px-2 py-0">
        <span className={cn(
          'inline-block w-3 shrink-0 select-none',
          isAdd && 'text-status-success-foreground',
          isRemove && 'text-status-error-foreground',
        )}>
          {isAdd ? '+' : isRemove ? '-' : ' '}
        </span>
        <span className="whitespace-pre ms-2">{content}</span>
      </td>
    </tr>
  );
}

function ContextGap({ context, header }: { context: GitDiffContext; header?: string }) {
  const { t } = useTranslation();
  const { lines, oldStart, newStart } = context;
  // Each gap opens independently, from the hunk above or the hunk below.
  const [range, setRange] = useState({ context, start: 0, end: lines.length });
  const { start, end } = range.context === context ? range : { start: 0, end: lines.length };
  const hidden = end - start;
  const atStart = oldStart === 1 && newStart === 1;
  const atEnd = header === undefined;
  const partiallyExpanded = start > 0 || end < lines.length;
  const expandAll = partiallyExpanded || hidden <= EXPAND_STEP;

  const renderLines = (from: number, to: number) => lines.slice(from, to).map((line, i) => (
    <DiffRow
      key={from + i}
      type="context"
      oldLine={oldStart + from + i}
      newLine={newStart + from + i}
      content={line}
    />
  ));

  const expandButton = (direction: 'above' | 'below' | 'all') => {
    const Icon = direction === 'above' ? ArrowUp : direction === 'below' ? ArrowDown : ArrowsOutLineVertical;
    const label = direction !== 'all'
      ? t(direction === 'above' ? 'git.expandAbove' : 'git.expandBelow', { count: EXPAND_STEP })
      : partiallyExpanded
        ? t('git.expandAll', { count: hidden })
        : t(hidden === 1 ? 'git.expandLine' : 'git.expandLines', { count: hidden });
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        className="flex h-7 min-w-9 cursor-pointer items-center justify-center gap-1.5 px-2 text-status-info-foreground hover:bg-status-info/15 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        onClick={() => {
          if (direction === 'above') setRange({ context, start, end: end - EXPAND_STEP });
          else if (direction === 'below') setRange({ context, start: start + EXPAND_STEP, end });
          else setRange({ context, start: end, end });
        }}
      >
        <Icon size={15} weight="bold" aria-hidden="true" />
        {(direction === 'all' || atStart || atEnd) && label}
      </button>
    );
  };

  return (
    <>
      {renderLines(0, start)}
      {hidden > 0 && (
        <tr className="bg-status-info-muted">
          <td colSpan={3} className="p-0">
            <div className="flex items-center gap-3 whitespace-nowrap text-muted-foreground">
              <div className="sticky left-0 shrink-0 bg-background">
                <div className="flex items-center bg-status-info-muted font-sans text-xs">
                  {expandAll ? expandButton('all') : (
                    <>
                      {!atStart && expandButton('below')}
                      {!atEnd && expandButton('above')}
                      <span className="px-2">{t('git.hiddenLines', { count: hidden })}</span>
                    </>
                  )}
                </div>
              </div>
              {header}
            </div>
          </td>
        </tr>
      )}
      {renderLines(end, lines.length)}
    </>
  );
}

export const DiffView = memo(function DiffView({ diffResponse }: { diffResponse: GitFileDiffResponse }) {
  const { t } = useTranslation();
  const { diff, binary, truncated, oldPath, path, context } = diffResponse;
  const parsed = parseUnifiedDiff(diff);

  if (binary) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {t('git.binaryFile')}
      </div>
    );
  }

  if (!diff || parsed.hunks.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-8 text-center text-sm text-muted-foreground">
        {oldPath && (
          <div className="mb-2 border-b border-border/40 px-4 py-2 text-xs font-mono text-muted-foreground">
            {oldPath} → {path}
          </div>
        )}
        {t('git.noChanges')}
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto">
      {truncated && (
        <div className="sticky top-0 z-10 border-b border-border/40 bg-status-warning/10 px-4 py-2 text-xs text-status-warning-foreground">
          {t('git.diffTruncated')}
        </div>
      )}
      {oldPath && (
        <div className="border-b border-border/40 px-4 py-2 text-xs font-mono text-muted-foreground">
          {oldPath} → {path}
        </div>
      )}
      <table className="w-max min-w-full border-collapse text-[12px] font-mono leading-[20px]">
        <tbody>
          {parsed.hunks.map((hunk, index) => {
            const { before, after } = (!truncated && context?.[index]) || {};
            return (
              <Fragment key={index}>
                {before ? (
                  <ContextGap context={before} header={hunk.header} />
                ) : (
                  <tr className="bg-muted/40">
                    <td colSpan={3} className="px-3 py-0.5 text-muted-foreground">{hunk.header}</td>
                  </tr>
                )}
                {alignHunkRows(hunk).map((row, rowIndex) => row.type === 'change' ? (
                  <Fragment key={rowIndex}>
                    <DiffRow type="remove" oldLine={row.oldLine} content={row.oldContent} />
                    <DiffRow type="add" newLine={row.newLine} content={row.newContent} />
                  </Fragment>
                ) : (
                  <DiffRow
                    key={rowIndex}
                    type={row.type}
                    oldLine={row.oldLine}
                    newLine={row.newLine}
                    content={row.newContent ?? row.oldContent}
                  />
                ))}
                {after && <ContextGap context={after} />}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
});
