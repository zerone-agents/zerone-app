'use client';

import { Fragment } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { cn } from '@/lib/utils';
import { parseUnifiedDiff, alignHunkRows } from '@/lib/diff-parser';
import type { GitFileDiffResponse } from '@/types';

interface DiffViewProps {
  diffResponse: GitFileDiffResponse;
}

export function DiffView({ diffResponse }: DiffViewProps) {
  const { t } = useTranslation();
  const { diff, binary, truncated, oldPath, path } = diffResponse;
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
      <div className="min-w-full">
        <table className="w-max border-collapse text-[12px] font-mono leading-[20px]">
          <tbody>
            {parsed.hunks.map((hunk, hunkIndex) => (
              <Fragment key={`hunk-${hunkIndex}`}>
                <tr className="bg-muted/40">
                  <td colSpan={3} className="px-3 py-0.5 text-muted-foreground">
                    {hunk.header}
                  </td>
                </tr>
                {alignHunkRows(hunk).map((row, rowIndex) => {
                  if (row.type === 'change') {
                    return (
                      <Fragment key={`row-${hunkIndex}-${rowIndex}`}>
                        <tr className="bg-status-error/10">
                          <td className="w-12 select-none border-r border-border/40 px-2 py-0 text-right tabular-nums text-status-error-foreground">
                            {row.oldLine ?? ''}
                          </td>
                          <td className="w-12 select-none border-r border-border/40 px-2 py-0 text-right tabular-nums text-muted-foreground" />
                          <td className="min-w-0 px-2 py-0">
                            <span className="inline-block w-3 shrink-0 select-none text-status-error-foreground">-</span>
                            <span className="whitespace-pre ms-2">{row.oldContent}</span>
                          </td>
                        </tr>
                        <tr className="bg-status-success/10">
                          <td className="w-12 select-none border-r border-border/40 px-2 py-0 text-right tabular-nums text-muted-foreground" />
                          <td className="w-12 select-none border-r border-border/40 px-2 py-0 text-right tabular-nums text-status-success-foreground">
                            {row.newLine ?? ''}
                          </td>
                          <td className="min-w-0 px-2 py-0">
                            <span className="inline-block w-3 shrink-0 select-none text-status-success-foreground">+</span>
                            <span className="whitespace-pre ms-2">{row.newContent}</span>
                          </td>
                        </tr>
                      </Fragment>
                    );
                  }

                  const isAdd = row.type === 'add';
                  const isRemove = row.type === 'remove';
                  const content = isAdd ? row.newContent : row.oldContent;

                  return (
                    <tr
                      key={`row-${hunkIndex}-${rowIndex}`}
                      className={cn(
                        isAdd && 'bg-status-success/10',
                        isRemove && 'bg-status-error/10'
                      )}
                    >
                      <td
                        className={cn(
                          'w-12 select-none border-r border-border/40 px-2 py-0 text-right tabular-nums text-muted-foreground',
                          isRemove && 'text-status-error-foreground'
                        )}
                      >
                        {row.oldLine ?? ''}
                      </td>
                      <td
                        className={cn(
                          'w-12 select-none border-r border-border/40 px-2 py-0 text-right tabular-nums text-muted-foreground',
                          isAdd && 'text-status-success-foreground'
                        )}
                      >
                        {row.newLine ?? ''}
                      </td>
                      <td className="min-w-0 px-2 py-0">
                        <span
                          className={cn(
                            'inline-block w-3 shrink-0 select-none',
                            isAdd && 'text-status-success-foreground',
                            isRemove && 'text-status-error-foreground'
                          )}
                        >
                          {isAdd ? '+' : isRemove ? '-' : ' '}
                        </span>
                        <span className="whitespace-pre ms-2">{content}</span>
                      </td>
                    </tr>
                  );
                })}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
