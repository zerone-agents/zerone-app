'use client';

import { useRef, useState, useEffect } from 'react';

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

  if (!metadata || typeof metadata !== 'object') return null;
  const diff = (metadata as Record<string, unknown>).diff;
  if (typeof diff !== 'string' || !diff.trim()) return null;

  if (!wide) {
    return (
      <div ref={containerRef} className="mt-1">
        <UnifiedDiffCodeBlock diff={diff} />
      </div>
    );
  }

  const parsed = parseUnifiedDiff(diff);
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
