'use client';

import { cn } from '@/lib/utils';

interface UnifiedDiffCodeBlockProps {
  diff: string;
}

export function UnifiedDiffCodeBlock({ diff }: UnifiedDiffCodeBlockProps) {
  const lines = diff.split('\n');

  return (
    <div className="overflow-x-auto rounded border border-border/60 bg-muted/30 text-xs">
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, idx) => {
            const marker = line.charAt(0);
            const isFileHeader = line.startsWith('---') || line.startsWith('+++');
            const isAdd = !isFileHeader && marker === '+';
            const isRemove = !isFileHeader && marker === '-';
            return (
              <tr
                key={idx}
                className={cn(
                  isAdd && 'bg-status-success-muted',
                  isRemove && 'bg-status-error-muted'
                )}
              >
                <td className="select-none w-10 pr-2 pl-1 text-right text-muted-foreground/60 font-mono">
                  {idx + 1}
                </td>
                <td className="px-2 font-mono whitespace-pre">{line}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
