'use client';

import { useRef, useState, useEffect, useMemo } from 'react';

import { SideBySideDiff } from './SideBySideDiff';
import { UnifiedDiffCodeBlock } from './UnifiedDiffCodeBlock';
import { parseUnifiedDiff } from '@/lib/diff-parser';

interface EditDiffViewerProps {
  metadata?: unknown;
}

const BREAKPOINT_PX = 640;

export function EditDiffViewer({ metadata }: EditDiffViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);

  useEffect(() => {
    if (!containerRef.current) return;
    const el = containerRef.current;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setWide(entry.contentRect.width >= BREAKPOINT_PX);
      }
    });
    observer.observe(el);
    setWide(el.clientWidth >= BREAKPOINT_PX);
    return () => observer.disconnect();
  }, []);

  const diff =
    metadata && typeof metadata === 'object'
      ? (metadata as Record<string, unknown>).diff
      : undefined;
  const safeDiff = typeof diff === 'string' ? diff : '';
  const parsed = useMemo(() => parseUnifiedDiff(safeDiff), [safeDiff]);
  if (!metadata || typeof metadata !== 'object' || typeof diff !== 'string' || !diff.trim()) return null;

  if (!wide) {
    return (
      <div ref={containerRef} className="mt-1">
        <UnifiedDiffCodeBlock diff={diff} />
      </div>
    );
  }

  if (parsed.hunks.length === 0) {
    return (
      <div ref={containerRef} className="mt-1">
        <UnifiedDiffCodeBlock diff={diff} />
      </div>
    );
  }

  return (
    <div ref={containerRef} className="mt-1">
      <SideBySideDiff hunks={parsed.hunks} />
    </div>
  );
}
