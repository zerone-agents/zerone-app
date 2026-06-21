'use client';

import { useMemo } from 'react';

import { SideBySideDiff } from './SideBySideDiff';
import { parseUnifiedDiff } from '@/lib/diff-parser';

interface EditDiffViewerProps {
  metadata?: unknown;
}

export function EditDiffViewer({ metadata }: EditDiffViewerProps) {
  const diff =
    metadata && typeof metadata === 'object'
      ? (metadata as Record<string, unknown>).diff
      : undefined;
  const safeDiff = typeof diff === 'string' ? diff : '';
  const parsed = useMemo(() => parseUnifiedDiff(safeDiff), [safeDiff]);

  if (!metadata || typeof metadata !== 'object' || typeof diff !== 'string' || !diff.trim()) {
    return null;
  }

  return (
    <div className="mt-1 @container">
      <div className="block @min-[640px]:hidden">
        <SideBySideDiff hunks={parsed.hunks} inline />
      </div>
      <div className="hidden @min-[640px]:block">
        <SideBySideDiff hunks={parsed.hunks} />
      </div>
    </div>
  );
}
